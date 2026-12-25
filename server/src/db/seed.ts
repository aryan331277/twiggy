import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getDb, runTransaction, type AppDb } from './database.js';
import { CITY_COORDS } from '../types.js';
import { RESTAURANTS_DATA } from '../data/restaurantsData.js';
import { DISHES_DATA } from '../data/dishesData.js';

const currentUrl =
  typeof import.meta !== 'undefined' && import.meta.url
    ? import.meta.url
    : pathToFileURL(path.join(process.cwd(), 'dist/db/seed.js')).href;
const __dirname = path.dirname(fileURLToPath(currentUrl));

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const hashBuf = Buffer.from(hash, 'hex');
  if (derived.length !== hashBuf.length) return false;
  return crypto.timingSafeEqual(derived, hashBuf);
}

export function seedDatabase(db: AppDb, datasetDir?: string): {
  restaurants: number;
  dishes: number;
} {
  const existingCount = (db.prepare('SELECT COUNT(*) as c FROM restaurants').get() as { c: number }).c;
  if (existingCount > 0) {
    const dishCount = (db.prepare('SELECT COUNT(*) as c FROM dishes').get() as { c: number }).c;
    return { restaurants: existingCount, dishes: dishCount };
  }

  let rawRestaurants: RawRestaurant[];
  let rawDishes: RawDish[];
  if (datasetDir) {
    rawRestaurants = JSON.parse(fs.readFileSync(path.join(datasetDir, 'restaurants.json'), 'utf-8'));
    rawDishes = JSON.parse(fs.readFileSync(path.join(datasetDir, 'dishes.json'), 'utf-8'));
  } else {
    rawRestaurants = RESTAURANTS_DATA as unknown as RawRestaurant[];
    rawDishes = DISHES_DATA as unknown as RawDish[];
  }

  const insertRestaurant = db.prepare(`
    INSERT OR REPLACE INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertDish = db.prepare(`
    INSERT OR REPLACE INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  runTransaction(db, () => {
    for (const r of rawRestaurants) {
      insertRestaurant.run(
        r.id,
        r.name,
        r.city,
        r.cuisine,
        r.description,
        r.lat,
        r.lng,
        r.rating,
        r.open_hours,
        r.is_open ? 1 : 0,
        r.price_band
      );
    }
    for (const d of rawDishes) {
      insertDish.run(
        d.id,
        d.restaurant_id,
        d.name,
        d.veg_type,
        d.jain_friendly ? 1 : 0,
        d.spice_level,
        JSON.stringify(d.allergens || []),
        d.price,
        d.prep_minutes,
        d.rating
      );
    }

    const demoExists = db.prepare('SELECT id FROM users WHERE email = ?').get('demo@twiggy.in');
    if (!demoExists) {
      const coords = CITY_COORDS.Bengaluru;
      db.prepare(`
        INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'user_demo_001',
        'demo@twiggy.in',
        hashPassword('twiggy123'),
        'Aarav Sharma',
        'Bengaluru',
        coords.defaultAddress,
        coords.lat,
        coords.lng,
        'veg',
        JSON.stringify(['peanut']),
        500,
        0,
        new Date().toISOString()
      );
    }
  });

  return { restaurants: rawRestaurants.length, dishes: rawDishes.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(currentUrl);
if (isMain) {
  const db = getDb();
  const result = seedDatabase(db);
  console.log(`Seeded ${result.restaurants} restaurants and ${result.dishes} dishes.`);
}
