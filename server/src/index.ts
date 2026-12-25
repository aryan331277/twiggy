import express, { type Express } from 'express';

const PORT = Number(process.env.PORT || 3001);

const rootApp = express();
let innerApp: Express | null = null;
let initPromise: Promise<Express> | null = null;

async function ensureReady(): Promise<Express> {
  if (innerApp) return innerApp;
  if (!initPromise) {
    initPromise = (async () => {
      try {
        await import('dotenv/config');
      } catch {
        // Optional in serverless environments
      }
      const { initDb } = await import('./db/database.js');
      const { seedDatabase } = await import('./db/seed.js');
      const { createApp } = await import('./createApp.js');

      const db = await initDb();
      const seeded = seedDatabase(db);
      console.log(`Database ready (${seeded.restaurants} restaurants, ${seeded.dishes} dishes).`);
      innerApp = createApp(db);
      return innerApp;
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

rootApp.use(async (req, res, next) => {
  try {
    const app = await ensureReady();
    app(req, res, next);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    console.error('Server boot error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'BOOT_ERROR', message, stack });
    }
  }
});

if (!process.env.VERCEL) {
  ensureReady()
    .then(() => {
      rootApp.listen(PORT, () => {
        console.log(`Twiggy Genie server listening on http://localhost:${PORT}`);
        console.log(`MCP Streamable HTTP endpoint: http://localhost:${PORT}/mcp`);
      });
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

export default rootApp;
