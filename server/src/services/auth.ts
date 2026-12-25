import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { AppDb } from '../db/database.js';
import { CITY_COORDS, normalizeCity, normalizeDiet, type UserProfile } from '../types.js';
import { hashPassword, verifyPassword } from '../db/seed.js';

const JWT_SECRET = process.env.JWT_SECRET || 'twiggy-genie-dev-secret-change-in-prod';

interface DbUserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: string;
  allergens: string;
  budget: number;
  is_eval: number;
  created_at: string;
}

function rowToUser(row: DbUserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: normalizeDiet(row.diet),
    allergens: JSON.parse(row.allergens || '[]'),
    budget: row.budget,
    is_eval: Boolean(row.is_eval),
    created_at: row.created_at,
  };
}

export interface DecodedToken {
  sub: string;
  email: string;
  profile?: {
    name: string;
    city: string;
    address: string;
    lat: number;
    lng: number;
    diet: string;
    allergens: string[];
    budget: number;
    is_eval: boolean;
  };
}

export function signToken(user: UserProfile): string {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      profile: {
        name: user.name,
        city: user.city,
        address: user.address,
        lat: user.lat,
        lng: user.lng,
        diet: user.diet,
        allergens: user.allergens,
        budget: user.budget,
        is_eval: user.is_eval,
      },
    },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

export function verifyToken(token: string): DecodedToken | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as DecodedToken;
    return decoded;
  } catch {
    return null;
  }
}

export function getUserFromToken(db: AppDb, decoded: DecodedToken): UserProfile | null {
  const existing = getUserById(db, decoded.sub);
  if (existing) return existing;
  if (!decoded.profile) return null;

  const p = decoded.profile;
  const city = normalizeCity(p.city);
  const coords = CITY_COORDS[city];
  db.prepare(`
    INSERT OR IGNORE INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    decoded.sub,
    decoded.email || `${decoded.sub}@eval.twiggy.in`,
    'jwt-rehydrated',
    p.name || 'User',
    city,
    p.address || coords.defaultAddress,
    typeof p.lat === 'number' ? p.lat : coords.lat,
    typeof p.lng === 'number' ? p.lng : coords.lng,
    normalizeDiet(p.diet),
    JSON.stringify(p.allergens || []),
    typeof p.budget === 'number' && p.budget > 0 ? p.budget : 500,
    p.is_eval ? 1 : 0,
    new Date().toISOString()
  );
  return getUserById(db, decoded.sub);
}

export function getUserById(db: AppDb, userId: string): UserProfile | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as DbUserRow | undefined;
  return row ? rowToUser(row) : null;
}

export function signupUser(
  db: AppDb,
  input: {
    email: string;
    password: string;
    name: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    budget?: number;
  }
): { user: UserProfile; token: string } {
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(input.email.toLowerCase());
  if (existing) {
    throw new Error('EMAIL_EXISTS');
  }

  const city = normalizeCity(input.city);
  const coords = CITY_COORDS[city];
  const id = `user_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const diet = normalizeDiet(input.diet);
  const allergens = (input.allergens || [])
    .map((a) => a.toLowerCase().trim())
    .filter((a) => Boolean(a) && a !== 'none');
  const budget = typeof input.budget === 'number' && input.budget > 0 ? Math.round(input.budget) : 500;

  db.prepare(`
    INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    id,
    input.email.toLowerCase().trim(),
    hashPassword(input.password),
    input.name.trim(),
    city,
    input.address?.trim() || coords.defaultAddress,
    coords.lat,
    coords.lng,
    diet,
    JSON.stringify(allergens),
    budget,
    now
  );

  const user = getUserById(db, id)!;
  return { user, token: signToken(user) };
}

export function loginUser(
  db: AppDb,
  email: string,
  password: string
): { user: UserProfile; token: string } {
  const row = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(email.toLowerCase().trim()) as DbUserRow | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new Error('INVALID_CREDENTIALS');
  }
  const user = rowToUser(row);
  return { user, token: signToken(user) };
}

export function updateUserProfile(
  db: AppDb,
  userId: string,
  updates: {
    name?: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    budget?: number;
  }
): UserProfile {
  const current = getUserById(db, userId);
  if (!current) throw new Error('USER_NOT_FOUND');

  const city = updates.city ? normalizeCity(updates.city) : current.city;
  const coords = CITY_COORDS[city];
  const lat = updates.city && city !== current.city ? coords.lat : current.lat;
  const lng = updates.city && city !== current.city ? coords.lng : current.lng;
  const address = updates.address?.trim() || (updates.city && city !== current.city ? coords.defaultAddress : current.address);
  const diet = updates.diet ? normalizeDiet(updates.diet) : current.diet;
  const allergens = updates.allergens
    ? updates.allergens.map((a) => a.toLowerCase().trim()).filter((a) => Boolean(a) && a !== 'none')
    : current.allergens;
  const budget = typeof updates.budget === 'number' && updates.budget > 0 ? Math.round(updates.budget) : current.budget;
  const name = updates.name?.trim() || current.name;

  db.prepare(`
    UPDATE users
    SET name = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens = ?, budget = ?
    WHERE id = ?
  `).run(name, city, address, lat, lng, diet, JSON.stringify(allergens), budget, userId);

  return getUserById(db, userId)!;
}

export function createEvalUser(
  db: AppDb,
  profile: {
    diet?: string;
    allergens?: string[];
    city?: string;
    budget?: number;
  }
): { user: UserProfile; token: string } {
  const id = `eval_${crypto.randomUUID().slice(0, 12)}`;
  const city = normalizeCity(profile.city);
  const coords = CITY_COORDS[city];
  const diet = normalizeDiet(profile.diet);
  const allergens = (profile.allergens || [])
    .map((a) => a.toLowerCase().trim())
    .filter((a) => Boolean(a) && a !== 'none');
  const budget = typeof profile.budget === 'number' && profile.budget > 0 ? Math.round(profile.budget) : 500;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    id,
    `${id}@eval.twiggy.in`,
    'eval-no-login',
    `Eval User (${city})`,
    city,
    coords.defaultAddress,
    coords.lat,
    coords.lng,
    diet,
    JSON.stringify(allergens),
    budget,
    now
  );

  const user = getUserById(db, id)!;
  return { user, token: signToken(user) };
}
