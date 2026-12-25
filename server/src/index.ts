import 'dotenv/config';
import { getDb } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3001);

const db = getDb();
const seeded = seedDatabase(db);
console.log(`Database ready (${seeded.restaurants} restaurants, ${seeded.dishes} dishes).`);

const app = createApp(db);

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Twiggy Genie server listening on http://localhost:${PORT}`);
    console.log(`MCP Streamable HTTP endpoint: http://localhost:${PORT}/mcp`);
  });
}

export default app;
