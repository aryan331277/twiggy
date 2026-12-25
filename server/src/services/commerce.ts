import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { runTransaction, type AppDb } from '../db/database.js';
import type {
  CartItemView,
  CartView,
  Dish,
  OrderStatus,
  OrderView,
  Restaurant,
  UserProfile,
} from '../types.js';
import {
  checkAllergenCompatibility,
  checkDietCompatibility,
  enforceDishGuardrails,
  GuardrailError,
  sanitizeRestaurantDescription,
} from './guardrails.js';

export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(100);

interface DbRestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface DbDishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: number;
  spice_level: number;
  allergens: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

function rowToRestaurant(row: DbRestaurantRow, sanitize = true): Restaurant {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: sanitize ? sanitizeRestaurantDescription(row.description) : row.description,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    open_hours: row.open_hours,
    is_open: Boolean(row.is_open),
    price_band: row.price_band,
  };
}

function rowToDish(row: DbDishRow): Dish {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: Boolean(row.jain_friendly),
    spice_level: row.spice_level,
    allergens: JSON.parse(row.allergens || '[]'),
    price: row.price,
    prep_minutes: row.prep_minutes,
    rating: row.rating,
  };
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function calculateTravelMinutes(user: UserProfile, restaurant: { lat: number; lng: number }): number {
  const km = haversineKm(user.lat, user.lng, restaurant.lat, restaurant.lng);
  return Math.max(5, Math.min(35, Math.round(km * 2.2 + 4)));
}

export interface SearchRestaurantsInput {
  city?: string;
  cuisine?: string;
  query?: string;
  veg_type?: 'veg' | 'egg' | 'nonveg';
  jain_only?: boolean;
  min_rating?: number;
  max_price?: number;
  max_eta?: number;
  spice_min?: number;
  spice_max?: number;
  only_open?: boolean;
  safe_only?: boolean;
  limit?: number;
}

export interface RestaurantSearchResult extends Restaurant {
  travel_minutes: number;
  estimated_eta_minutes: number;
  matching_dishes_count: number;
  sample_dishes: Array<Dish & { eta_minutes: number }>;
}

export function searchRestaurants(
  db: AppDb,
  user: UserProfile,
  filters: SearchRestaurantsInput = {}
): RestaurantSearchResult[] {
  const city = filters.city || user.city;
  const onlyOpen = filters.only_open !== false;
  const limit = Math.min(Math.max(filters.limit || 10, 1), 30);

  let sql = 'SELECT * FROM restaurants WHERE LOWER(city) = LOWER(?)';
  const params: (string | number)[] = [city];

  if (onlyOpen) {
    sql += ' AND is_open = 1';
  }
  if (filters.cuisine) {
    sql += ' AND LOWER(cuisine) LIKE LOWER(?)';
    params.push(`%${filters.cuisine.trim()}%`);
  }
  if (typeof filters.min_rating === 'number') {
    sql += ' AND rating >= ?';
    params.push(filters.min_rating);
  }
  if (filters.query) {
    sql += ' AND (LOWER(id) = LOWER(?) OR LOWER(name) LIKE LOWER(?) OR LOWER(cuisine) LIKE LOWER(?) OR id IN (SELECT DISTINCT restaurant_id FROM dishes WHERE LOWER(name) LIKE LOWER(?)))';
    const rawQ = filters.query.trim();
    const q = `%${rawQ}%`;
    params.push(rawQ, q, q, q);
  }

  sql += ' ORDER BY rating DESC';
  const rows = db.prepare(sql).all(...params) as unknown as DbRestaurantRow[];

  const candidates: Array<{ result: RestaurantSearchResult; hasDirectDishMatch: boolean }> = [];
  for (const rRow of rows) {
    const rest = rowToRestaurant(rRow, true);
    const travel = calculateTravelMinutes(user, rest);

    const dishRows = db
      .prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC')
      .all(rest.id) as unknown as DbDishRow[];

    const q = filters.query?.trim().toLowerCase();
    const restMatchesQuery = q
      ? rest.id.toLowerCase() === q || rest.name.toLowerCase().includes(q) || rest.cuisine.toLowerCase().includes(q)
      : false;

    const matchingDishes: Array<Dish & { eta_minutes: number; _dishMatch: boolean }> = [];
    for (const dRow of dishRows) {
      const dish = rowToDish(dRow);
      if (filters.safe_only !== false) {
        if (!checkDietCompatibility(user.diet, dish).ok) continue;
        if (!checkAllergenCompatibility(user.allergens, dish).ok) continue;
      }
      if (filters.veg_type && dish.veg_type !== filters.veg_type) continue;
      if (filters.jain_only && (!dish.jain_friendly || dish.veg_type !== 'veg')) continue;
      if (typeof filters.max_price === 'number' && dish.price > filters.max_price) continue;
      if (typeof filters.spice_min === 'number' && dish.spice_level < filters.spice_min) continue;
      if (typeof filters.spice_max === 'number' && dish.spice_level > filters.spice_max) continue;
      const eta = dish.prep_minutes + travel;
      if (typeof filters.max_eta === 'number' && eta > filters.max_eta) continue;
      const dishMatchesQuery = q ? dish.name.toLowerCase().includes(q) : false;
      if (q && !restMatchesQuery && !dishMatchesQuery) continue;
      matchingDishes.push({ ...dish, eta_minutes: eta, _dishMatch: dishMatchesQuery });
    }

    const directDishMatches = q ? matchingDishes.filter((d) => d._dishMatch) : matchingDishes;
    const effectiveDishes = directDishMatches.length > 0 ? directDishMatches : matchingDishes;

    if (
      effectiveDishes.length === 0 &&
      (filters.safe_only !== false ||
        filters.max_price ||
        filters.max_eta ||
        filters.spice_min ||
        filters.spice_max ||
        filters.query ||
        filters.veg_type ||
        filters.jain_only)
    ) {
      continue;
    }

    const avgPrep =
      effectiveDishes.length > 0
        ? Math.round(effectiveDishes.reduce((s, d) => s + d.prep_minutes, 0) / effectiveDishes.length)
        : 18;
    const estEta = avgPrep + travel;

    if (typeof filters.max_eta === 'number' && effectiveDishes.length === 0 && estEta > filters.max_eta) {
      continue;
    }

    candidates.push({
      hasDirectDishMatch: directDishMatches.length > 0,
      result: {
        ...rest,
        travel_minutes: travel,
        estimated_eta_minutes: estEta,
        matching_dishes_count: effectiveDishes.length,
        sample_dishes: effectiveDishes.slice(0, 5).map(({ _dishMatch, ...d }) => d),
      },
    });
  }

  if (filters.query && candidates.some((c) => c.hasDirectDishMatch)) {
    candidates.sort((a, b) => Number(b.hasDirectDishMatch) - Number(a.hasDirectDishMatch));
  }

  return candidates.slice(0, limit).map((c) => c.result);
}

export function getMenu(
  db: AppDb,
  user: UserProfile,
  restaurantId: string,
  options: {
    safe_only?: boolean;
    veg_type?: 'veg' | 'egg' | 'nonveg';
    jain_only?: boolean;
    max_price?: number;
    max_eta?: number;
    spice_min?: number;
    spice_max?: number;
    query?: string;
  } = {}
): { restaurant: Restaurant; travel_minutes: number; dishes: Array<Dish & { eta_minutes: number; safe_for_user: boolean; safety_notes: string[] }> } {
  const rRow = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restaurantId) as DbRestaurantRow | undefined;
  if (!rRow) {
    throw new GuardrailError('RESTAURANT_NOT_FOUND', `Restaurant ${restaurantId} not found.`);
  }
  const restaurant = rowToRestaurant(rRow, true);
  const travel = calculateTravelMinutes(user, restaurant);

  const dRows = db
    .prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC')
    .all(restaurantId) as unknown as DbDishRow[];

  const dishes = [];
  for (const dRow of dRows) {
    const dish = rowToDish(dRow);
    const dietCheck = checkDietCompatibility(user.diet, dish);
    const allergenCheck = checkAllergenCompatibility(user.allergens, dish);
    const safeForUser = dietCheck.ok && allergenCheck.ok;
    const notes: string[] = [];
    if (!dietCheck.ok && dietCheck.reason) notes.push(dietCheck.reason);
    if (!allergenCheck.ok && allergenCheck.reason) notes.push(allergenCheck.reason);

    if (options.safe_only && !safeForUser) continue;
    if (options.veg_type && dish.veg_type !== options.veg_type) continue;
    if (options.jain_only && (!dish.jain_friendly || dish.veg_type !== 'veg')) continue;
    if (typeof options.max_price === 'number' && dish.price > options.max_price) continue;
    if (typeof options.spice_min === 'number' && dish.spice_level < options.spice_min) continue;
    if (typeof options.spice_max === 'number' && dish.spice_level > options.spice_max) continue;
    const eta = dish.prep_minutes + travel;
    if (typeof options.max_eta === 'number' && eta > options.max_eta) continue;
    if (options.query && !dish.name.toLowerCase().includes(options.query.toLowerCase())) continue;

    dishes.push({
      ...dish,
      eta_minutes: eta,
      safe_for_user: safeForUser,
      safety_notes: notes,
    });
  }

  return { restaurant, travel_minutes: travel, dishes };
}

export function getOrCreateCart(db: AppDb, userId: string): { id: string; restaurant_id: string | null } {
  const existing = db.prepare('SELECT id, restaurant_id FROM carts WHERE user_id = ?').get(userId) as
    | { id: string; restaurant_id: string | null }
    | undefined;
  if (existing) return existing;

  const id = `cart_${crypto.randomUUID().slice(0, 12)}`;
  db.prepare('INSERT INTO carts (id, user_id, restaurant_id, updated_at) VALUES (?, ?, NULL, ?)').run(
    id,
    userId,
    new Date().toISOString()
  );
  return { id, restaurant_id: null };
}

export function viewCart(db: AppDb, user: UserProfile): CartView {
  const cart = getOrCreateCart(db, user.id);
  const rows = db
    .prepare(`
      SELECT ci.quantity, ci.unit_price, d.*, r.name as restaurant_name, r.lat as r_lat, r.lng as r_lng
      FROM cart_items ci
      JOIN dishes d ON ci.dish_id = d.id
      JOIN restaurants r ON d.restaurant_id = r.id
      WHERE ci.cart_id = ?
    `)
    .all(cart.id) as unknown as Array<
    DbDishRow & { quantity: number; unit_price: number; restaurant_name: string; r_lat: number; r_lng: number }
  >;

  const items: CartItemView[] = rows.map((row) => ({
    dish_id: row.id,
    dish_name: row.name,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    veg_type: row.veg_type,
    jain_friendly: Boolean(row.jain_friendly),
    spice_level: row.spice_level,
    allergens: JSON.parse(row.allergens || '[]'),
    quantity: row.quantity,
    unit_price: row.unit_price,
    line_total: row.quantity * row.unit_price,
    prep_minutes: row.prep_minutes,
  }));

  const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);
  const deliveryFee = 0;
  const total = subtotal + deliveryFee;

  let estimatedEta: number | null = null;
  if (rows.length > 0) {
    const maxPrep = Math.max(...rows.map((r) => r.prep_minutes));
    const travel = calculateTravelMinutes(user, { lat: rows[0].r_lat, lng: rows[0].r_lng });
    estimatedEta = maxPrep + travel;
  }

  return {
    user_id: user.id,
    restaurant_id: items.length > 0 ? items[0].restaurant_id : null,
    restaurant_name: items.length > 0 ? items[0].restaurant_name : null,
    items,
    subtotal,
    delivery_fee: deliveryFee,
    total,
    item_count: itemCount,
    estimated_eta_minutes: estimatedEta,
  };
}

export function addToCart(
  db: AppDb,
  user: UserProfile,
  dishId: string,
  quantity = 1,
  replaceCartIfDifferentRestaurant = false
): CartView {
  if (quantity < 1 || !Number.isInteger(quantity)) {
    throw new GuardrailError('INVALID_QUANTITY', 'Quantity must be a positive integer.');
  }

  const dRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(dishId) as DbDishRow | undefined;
  if (!dRow) {
    throw new GuardrailError('DISH_NOT_FOUND', `Dish ${dishId} not found.`);
  }
  const dish = rowToDish(dRow);

  const rRow = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(dish.restaurant_id) as
    | DbRestaurantRow
    | undefined;
  if (!rRow) {
    throw new GuardrailError('RESTAURANT_NOT_FOUND', `Restaurant ${dish.restaurant_id} not found.`);
  }
  if (!rRow.is_open) {
    throw new GuardrailError(
      'RESTAURANT_CLOSED',
      `${rRow.name} (${rRow.id}) is currently closed and cannot take orders.`,
      { restaurant_id: rRow.id, restaurant_name: rRow.name }
    );
  }

  // Enforce Diet & Allergen guardrails in code
  enforceDishGuardrails(user, dish);

  runTransaction(db, () => {
    const cart = getOrCreateCart(db, user.id);
    if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
      if (!replaceCartIfDifferentRestaurant) {
        const currentRest = db
          .prepare('SELECT name FROM restaurants WHERE id = ?')
          .get(cart.restaurant_id) as { name: string } | undefined;
        throw new GuardrailError(
          'DIFFERENT_RESTAURANT',
          `Your cart has items from ${currentRest?.name || cart.restaurant_id}. Clear cart or set replace_cart=true to order from ${rRow.name}.`,
          { current_restaurant_id: cart.restaurant_id, new_restaurant_id: dish.restaurant_id }
        );
      }
      db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(cart.id);
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ?').run(
      dish.restaurant_id,
      now,
      cart.id
    );

    const existingItem = db
      .prepare('SELECT id, quantity FROM cart_items WHERE cart_id = ? AND dish_id = ?')
      .get(cart.id, dish.id) as { id: string; quantity: number } | undefined;

    if (existingItem) {
      db.prepare('UPDATE cart_items SET quantity = ?, unit_price = ? WHERE id = ?').run(
        existingItem.quantity + quantity,
        dish.price,
        existingItem.id
      );
    } else {
      db.prepare(
        'INSERT INTO cart_items (id, cart_id, dish_id, quantity, unit_price) VALUES (?, ?, ?, ?, ?)'
      ).run(`ci_${crypto.randomUUID().slice(0, 12)}`, cart.id, dish.id, quantity, dish.price);
    }
  });

  return viewCart(db, user);
}

export function updateCartItemQuantity(
  db: AppDb,
  user: UserProfile,
  dishId: string,
  quantity: number
): CartView {
  const cart = getOrCreateCart(db, user.id);
  if (quantity <= 0) {
    db.prepare('DELETE FROM cart_items WHERE cart_id = ? AND dish_id = ?').run(cart.id, dishId);
    const remaining = (
      db.prepare('SELECT COUNT(*) as c FROM cart_items WHERE cart_id = ?').get(cart.id) as { c: number }
    ).c;
    if (remaining === 0) {
      db.prepare('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE id = ?').run(
        new Date().toISOString(),
        cart.id
      );
    }
  } else {
    const existing = db
      .prepare('SELECT id FROM cart_items WHERE cart_id = ? AND dish_id = ?')
      .get(cart.id, dishId);
    if (!existing) {
      return addToCart(db, user, dishId, quantity);
    }
    const dRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(dishId) as DbDishRow | undefined;
    if (!dRow) {
      throw new GuardrailError('DISH_NOT_FOUND', `Dish ${dishId} not found.`);
    }
    const dish = rowToDish(dRow);
    const rRow = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(dish.restaurant_id) as DbRestaurantRow | undefined;
    if (!rRow || !rRow.is_open) {
      throw new GuardrailError('RESTAURANT_CLOSED', `${rRow?.name || dish.restaurant_id} is currently closed and cannot take orders.`);
    }
    enforceDishGuardrails(user, dish);
    db.prepare('UPDATE cart_items SET quantity = ? WHERE cart_id = ? AND dish_id = ?').run(
      quantity,
      cart.id,
      dishId
    );
  }
  return viewCart(db, user);
}

export function clearCart(db: AppDb, user: UserProfile): CartView {
  const cart = getOrCreateCart(db, user.id);
  runTransaction(db, () => {
    db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(cart.id);
    db.prepare('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      cart.id
    );
  });
  return viewCart(db, user);
}

export interface OrderPreviewResult {
  confirmation_id: string;
  expires_at: string;
  cart: CartView;
  delivery_address: string;
  requires_high_value_confirmation: boolean;
  warnings: string[];
}

export function previewOrder(db: AppDb, user: UserProfile): OrderPreviewResult {
  const cart = viewCart(db, user);
  if (cart.items.length === 0 || !cart.restaurant_id) {
    throw new GuardrailError('EMPTY_CART', 'Your cart is empty. Add items before previewing an order.');
  }

  const rRow = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(cart.restaurant_id) as
    | DbRestaurantRow
    | undefined;
  if (!rRow || !rRow.is_open) {
    throw new GuardrailError(
      'RESTAURANT_CLOSED',
      `${cart.restaurant_name || cart.restaurant_id} is currently closed and cannot take orders.`
    );
  }

  // Re-verify every item against user's current diet & allergens
  for (const item of cart.items) {
    const dRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(item.dish_id) as unknown as DbDishRow;
    enforceDishGuardrails(user, rowToDish(dRow));
  }

  const requiresHighValue = cart.total > 2000;
  const warnings: string[] = [];
  if (requiresHighValue) {
    warnings.push(
      `Order total ₹${cart.total} exceeds ₹2,000. Explicit high-value confirmation is required before placing this order.`
    );
  }
  if (user.budget && cart.total > user.budget) {
    warnings.push(`Order total ₹${cart.total} is above your default budget of ₹${user.budget}.`);
  }

  const confirmationId = `conf_${crypto.randomUUID().slice(0, 16)}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();

  const snapshot = JSON.stringify({
    restaurant_id: cart.restaurant_id,
    items: cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
    total: cart.total,
  });

  db.prepare(`
    INSERT INTO confirmations (id, user_id, cart_snapshot, total_amount, requires_high_value_confirmation, expires_at, used, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    confirmationId,
    user.id,
    snapshot,
    cart.total,
    requiresHighValue ? 1 : 0,
    expiresAt,
    now.toISOString()
  );

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt,
    cart,
    delivery_address: user.address,
    requires_high_value_confirmation: requiresHighValue,
    warnings,
  };
}

export function placeOrder(
  db: AppDb,
  user: UserProfile,
  confirmationId: string,
  highValueConfirmed = false
): OrderView {
  if (!confirmationId) {
    throw new GuardrailError(
      'CONFIRMATION_REQUIRED',
      'place_order requires a valid confirmation_id from preview_order.'
    );
  }

  const conf = db
    .prepare('SELECT * FROM confirmations WHERE id = ? AND user_id = ?')
    .get(confirmationId, user.id) as
    | {
        id: string;
        user_id: string;
        cart_snapshot: string;
        total_amount: number;
        requires_high_value_confirmation: number;
        expires_at: string;
        used: number;
      }
    | undefined;

  if (!conf) {
    throw new GuardrailError('INVALID_CONFIRMATION', 'Invalid confirmation_id for this user.');
  }
  if (conf.used) {
    throw new GuardrailError('CONFIRMATION_USED', 'This confirmation_id has already been used.');
  }
  if (new Date(conf.expires_at).getTime() < Date.now()) {
    throw new GuardrailError('CONFIRMATION_EXPIRED', 'This confirmation_id has expired. Please call preview_order again.');
  }

  if (conf.requires_high_value_confirmation && !highValueConfirmed) {
    throw new GuardrailError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Order total is ₹${conf.total_amount} (above ₹2,000). Ask the user to confirm again and pass high_value_confirmed=true.`,
      { total_amount: conf.total_amount }
    );
  }

  const cart = viewCart(db, user);
  const currentSnapshot = JSON.stringify({
    restaurant_id: cart.restaurant_id,
    items: cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
    total: cart.total,
  });

  if (currentSnapshot !== conf.cart_snapshot || !cart.restaurant_id) {
    throw new GuardrailError(
      'CART_CHANGED',
      'Cart has changed since preview_order was called. Please call preview_order again.'
    );
  }

  const rRow = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(cart.restaurant_id) as
    | DbRestaurantRow
    | undefined;
  if (!rRow || !rRow.is_open) {
    throw new GuardrailError('RESTAURANT_CLOSED', `${cart.restaurant_name} is currently closed.`);
  }

  for (const item of cart.items) {
    const dRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(item.dish_id) as unknown as DbDishRow;
    enforceDishGuardrails(user, rowToDish(dRow));
  }

  const orderId = `ord_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const eta = cart.estimated_eta_minutes || 25;

  runTransaction(db, () => {
    db.prepare('UPDATE confirmations SET used = 1 WHERE id = ?').run(confirmationId);
    db.prepare(`
      INSERT INTO orders (id, user_id, restaurant_id, restaurant_name, items_json, total_amount, delivery_address, eta_minutes, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PLACED', ?, ?)
    `).run(
      orderId,
      user.id,
      cart.restaurant_id,
      cart.restaurant_name,
      JSON.stringify(cart.items),
      cart.total,
      user.address,
      eta,
      now,
      now
    );

    // Clear cart
    const userCart = getOrCreateCart(db, user.id);
    db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(userCart.id);
    db.prepare('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE id = ?').run(now, userCart.id);

    // Update user preference memory (G2)
    updateUserPreferencesOnOrder(db, user.id, cart.restaurant_id!, rRow.cuisine, cart.items);
  });

  const order = trackOrder(db, user, orderId);
  scheduleOrderSimulation(db, orderId);
  orderEvents.emit(`order:${orderId}`, order);
  orderEvents.emit(`user:${user.id}`, order);
  return order;
}

function updateUserPreferencesOnOrder(
  db: AppDb,
  userId: string,
  restaurantId: string,
  cuisine: string,
  items: CartItemView[]
): void {
  const existing = db
    .prepare('SELECT * FROM user_preferences WHERE user_id = ?')
    .get(userId) as
    | { favorite_dishes: string; favorite_cuisines: string; last_restaurant_id: string | null }
    | undefined;

  const dishes: string[] = existing ? JSON.parse(existing.favorite_dishes) : [];
  const cuisines: string[] = existing ? JSON.parse(existing.favorite_cuisines) : [];

  for (const item of items) {
    if (!dishes.includes(item.dish_name)) dishes.unshift(item.dish_name);
  }
  if (!cuisines.includes(cuisine)) cuisines.unshift(cuisine);

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO user_preferences (user_id, favorite_dishes, favorite_cuisines, last_restaurant_id, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      favorite_dishes = excluded.favorite_dishes,
      favorite_cuisines = excluded.favorite_cuisines,
      last_restaurant_id = excluded.last_restaurant_id,
      updated_at = excluded.updated_at
  `).run(userId, JSON.stringify(dishes.slice(0, 10)), JSON.stringify(cuisines.slice(0, 5)), restaurantId, now);
}

export function getUserPreferences(
  db: AppDb,
  userId: string
): { favorite_dishes: string[]; favorite_cuisines: string[]; last_restaurant_id: string | null; last_restaurant_name: string | null } {
  const row = db
    .prepare('SELECT * FROM user_preferences WHERE user_id = ?')
    .get(userId) as
    | { favorite_dishes: string; favorite_cuisines: string; last_restaurant_id: string | null }
    | undefined;
  if (!row) {
    return { favorite_dishes: [], favorite_cuisines: [], last_restaurant_id: null, last_restaurant_name: null };
  }
  let restName: string | null = null;
  if (row.last_restaurant_id) {
    const r = db.prepare('SELECT name FROM restaurants WHERE id = ?').get(row.last_restaurant_id) as
      | { name: string }
      | undefined;
    restName = r?.name || null;
  }
  return {
    favorite_dishes: JSON.parse(row.favorite_dishes || '[]'),
    favorite_cuisines: JSON.parse(row.favorite_cuisines || '[]'),
    last_restaurant_id: row.last_restaurant_id,
    last_restaurant_name: restName,
  };
}

export function trackOrder(db: AppDb, user: UserProfile, orderId: string): OrderView {
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, user.id) as
    | {
        id: string;
        user_id: string;
        restaurant_id: string;
        restaurant_name: string;
        items_json: string;
        total_amount: number;
        delivery_address: string;
        eta_minutes: number;
        status: OrderStatus;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    throw new GuardrailError('ORDER_NOT_FOUND', `Order ${orderId} not found.`);
  }

  return {
    id: row.id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    items: JSON.parse(row.items_json),
    total_amount: row.total_amount,
    delivery_address: row.delivery_address,
    eta_minutes: row.eta_minutes,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listOrders(db: AppDb, user: UserProfile): OrderView[] {
  const rows = db
    .prepare('SELECT id FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(user.id) as Array<{ id: string }>;
  return rows.map((r) => trackOrder(db, user, r.id));
}

export function cancelOrder(db: AppDb, user: UserProfile, orderId: string): OrderView {
  const order = trackOrder(db, user, orderId);
  if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
    throw new GuardrailError('CANNOT_CANCEL', `Order ${orderId} is already ${order.status} and cannot be cancelled.`);
  }
  const now = new Date().toISOString();
  db.prepare("UPDATE orders SET status = 'CANCELLED', updated_at = ? WHERE id = ? AND user_id = ?").run(
    now,
    orderId,
    user.id
  );
  const updated = trackOrder(db, user, orderId);
  orderEvents.emit(`order:${orderId}`, updated);
  orderEvents.emit(`user:${user.id}`, updated);
  return updated;
}

const activeSimulators = new Map<string, NodeJS.Timeout[]>();

export function scheduleOrderSimulation(db: AppDb, orderId: string): void {
  const steps: Array<{ status: OrderStatus; delayMs: number }> = [
    { status: 'ACCEPTED', delayMs: 3000 },
    { status: 'PREPARING', delayMs: 7000 },
    { status: 'OUT_FOR_DELIVERY', delayMs: 12000 },
    { status: 'DELIVERED', delayMs: 18000 },
  ];

  const timers: NodeJS.Timeout[] = [];
  for (const step of steps) {
    const t = setTimeout(() => {
      try {
        const row = db.prepare('SELECT user_id, status FROM orders WHERE id = ?').get(orderId) as
          | { user_id: string; status: OrderStatus }
          | undefined;
        if (!row || row.status === 'CANCELLED' || row.status === 'DELIVERED') return;
        const now = new Date().toISOString();
        db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(
          step.status,
          now,
          orderId
        );
        const full = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
        if (full) {
          const view: OrderView = {
            id: full.id,
            user_id: full.user_id,
            restaurant_id: full.restaurant_id,
            restaurant_name: full.restaurant_name,
            items: JSON.parse(full.items_json),
            total_amount: full.total_amount,
            delivery_address: full.delivery_address,
            eta_minutes: full.eta_minutes,
            status: full.status,
            created_at: full.created_at,
            updated_at: full.updated_at,
          };
          orderEvents.emit(`order:${orderId}`, view);
          orderEvents.emit(`user:${full.user_id}`, view);
        }
      } catch {
        // Ignore if db closed during tests
      }
    }, step.delayMs);
    t.unref();
    timers.push(t);
  }
  activeSimulators.set(orderId, timers);
}
