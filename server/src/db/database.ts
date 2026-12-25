import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const currentUrl =
  typeof import.meta !== 'undefined' && import.meta.url
    ? import.meta.url
    : pathToFileURL(path.join(process.cwd(), 'dist/db/database.js')).href;
const require = createRequire(currentUrl);
const __dirname = path.dirname(fileURLToPath(currentUrl));
const defaultDbPath = process.env.VERCEL
  ? '/tmp/twiggy.db'
  : path.resolve(__dirname, '../../twiggy.db');

export interface StatementLike {
  get(...params: unknown[]): any;
  all(...params: unknown[]): any[];
  run(...params: unknown[]): unknown;
}

export interface AppDb {
  exec(sql: string): void;
  prepare(sql: string): StatementLike;
  close(): void;
}

let dbInstance: AppDb | null = null;

function createNodeSqliteDb(resolvedPath: string): AppDb {
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
  const raw = new DatabaseSync(resolvedPath);
  if (resolvedPath !== ':memory:') {
    try {
      raw.exec('PRAGMA journal_mode = WAL;');
    } catch {
      // Ignore if filesystem does not support WAL
    }
  }
  raw.exec('PRAGMA foreign_keys = ON;');
  return raw as unknown as AppDb;
}

async function createSqlJsDb(resolvedPath: string): Promise<AppDb> {
  const initSqlJs = (await import('sql.js')).default;
  const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
  const wasmBinary = fs.readFileSync(wasmPath);
  const SQL = await initSqlJs({ wasmBinary: wasmBinary.buffer.slice(wasmBinary.byteOffset, wasmBinary.byteOffset + wasmBinary.byteLength) });

  let initialData: Uint8Array | undefined;
  if (resolvedPath !== ':memory:' && fs.existsSync(resolvedPath)) {
    initialData = fs.readFileSync(resolvedPath);
  }
  const sqlDb = initialData ? new SQL.Database(initialData) : new SQL.Database();
  sqlDb.exec('PRAGMA foreign_keys = ON;');

  let inTx = false;
  const persistIfNeeded = () => {
    if (resolvedPath === ':memory:' || inTx) return;
    try {
      const data = sqlDb.export();
      fs.writeFileSync(resolvedPath, Buffer.from(data));
    } catch {
      // Ignore write failures in read-only edge cases
    }
  };

  return {
    exec(sql: string) {
      if (/^\s*BEGIN\b/i.test(sql)) inTx = true;
      sqlDb.exec(sql);
      if (/^\s*(COMMIT|ROLLBACK)\b/i.test(sql)) {
        inTx = false;
        if (/^\s*COMMIT\b/i.test(sql)) persistIfNeeded();
      }
    },
    prepare(sql: string): StatementLike {
      return {
        get(...params: unknown[]) {
          const stmt = sqlDb.prepare(sql);
          try {
            if (params.length > 0) stmt.bind(params as any);
            return stmt.step() ? stmt.getAsObject() : undefined;
          } finally {
            stmt.free();
          }
        },
        all(...params: unknown[]) {
          const stmt = sqlDb.prepare(sql);
          const rows: any[] = [];
          try {
            if (params.length > 0) stmt.bind(params as any);
            while (stmt.step()) {
              rows.push(stmt.getAsObject());
            }
            return rows;
          } finally {
            stmt.free();
          }
        },
        run(...params: unknown[]) {
          sqlDb.run(sql, params as any);
          persistIfNeeded();
          return {};
        },
      };
    },
    close() {
      sqlDb.close();
    },
  };
}

export async function initDb(dbPath?: string, forceSqlJs = false): Promise<AppDb> {
  if (dbInstance && !forceSqlJs) return dbInstance;
  const resolved = dbPath || process.env.DATABASE_PATH || defaultDbPath;

  let db: AppDb;
  if (!forceSqlJs) {
    try {
      db = createNodeSqliteDb(resolved);
    } catch {
      db = await createSqlJsDb(resolved);
    }
  } else {
    db = await createSqlJsDb(resolved);
  }

  initSchema(db);
  if (!forceSqlJs) {
    dbInstance = db;
  }
  return db;
}

export function getDb(dbPath?: string): AppDb {
  if (dbInstance) return dbInstance;
  const resolved = dbPath || process.env.DATABASE_PATH || defaultDbPath;
  dbInstance = createNodeSqliteDb(resolved);
  initSchema(dbInstance);
  return dbInstance;
}

export function resetDbForTests(dbPath = ':memory:'): AppDb {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // Ignore already closed
    }
  }
  dbInstance = createNodeSqliteDb(dbPath);
  initSchema(dbInstance);
  return dbInstance;
}

export function runTransaction<T>(db: AppDb, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function initSchema(db: AppDb): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      address TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      diet TEXT NOT NULL DEFAULT 'veg',
      allergens TEXT NOT NULL DEFAULT '[]',
      budget INTEGER NOT NULL DEFAULT 500,
      is_eval INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      description TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      rating REAL NOT NULL,
      open_hours TEXT NOT NULL,
      is_open INTEGER NOT NULL,
      price_band INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
    CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON restaurants(cuisine);

    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      name TEXT NOT NULL,
      veg_type TEXT NOT NULL,
      jain_friendly INTEGER NOT NULL,
      spice_level INTEGER NOT NULL,
      allergens TEXT NOT NULL DEFAULT '[]',
      price INTEGER NOT NULL,
      prep_minutes INTEGER NOT NULL,
      rating REAL NOT NULL,
      FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
    CREATE INDEX IF NOT EXISTS idx_dishes_veg ON dishes(veg_type);

    CREATE TABLE IF NOT EXISTS carts (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL,
      restaurant_id TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (restaurant_id) REFERENCES restaurants(id)
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      id TEXT PRIMARY KEY,
      cart_id TEXT NOT NULL,
      dish_id TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price INTEGER NOT NULL,
      FOREIGN KEY (cart_id) REFERENCES carts(id) ON DELETE CASCADE,
      FOREIGN KEY (dish_id) REFERENCES dishes(id) ON DELETE CASCADE,
      UNIQUE(cart_id, dish_id)
    );

    CREATE TABLE IF NOT EXISTS confirmations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      cart_snapshot TEXT NOT NULL,
      total_amount INTEGER NOT NULL,
      requires_high_value_confirmation INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      restaurant_id TEXT NOT NULL,
      restaurant_name TEXT NOT NULL,
      items_json TEXT NOT NULL,
      total_amount INTEGER NOT NULL,
      delivery_address TEXT NOT NULL,
      eta_minutes INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);

    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id TEXT PRIMARY KEY,
      favorite_dishes TEXT NOT NULL DEFAULT '[]',
      favorite_cuisines TEXT NOT NULL DEFAULT '[]',
      last_restaurant_id TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);
}
