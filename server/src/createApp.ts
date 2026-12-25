import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AppDb } from './db/database.js';
import {
  createEvalUser,
  getUserFromToken,
  loginUser,
  signupUser,
  updateUserProfile,
  verifyToken,
} from './services/auth.js';
import {
  addToCart,
  cancelOrder,
  clearCart,
  getMenu,
  getUserPreferences,
  listOrders,
  orderEvents,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  updateCartItemQuantity,
  viewCart,
} from './services/commerce.js';
import { GuardrailError } from './services/guardrails.js';
import { createMcpExpressHandler } from './mcp/server.js';
import { resetSession, runGenieTurn } from './agent/genie.js';
import type { UserProfile } from './types.js';

declare global {
  namespace Express {
    interface Request {
      user?: UserProfile;
    }
  }
}

export function createApp(db: AppDb): express.Express {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  const requireAuth = (req: Request, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;
    const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;
    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : queryToken;

    if (!token) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Missing Bearer token' });
      return;
    }
    const decoded = verifyToken(token);
    if (!decoded) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid or expired token' });
      return;
    }
    const user = getUserFromToken(db, decoded);
    if (!user) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'User not found' });
      return;
    }
    req.user = user;
    next();
  };

  const handleErr = (res: Response, err: unknown): void => {
    if (err instanceof GuardrailError) {
      const status =
        err.code.includes('NOT_FOUND') ? 404 : err.code === 'RESTAURANT_CLOSED' ? 409 : 400;
      res.status(status).json({ error: err.code, message: err.message, details: err.details });
      return;
    }
    const msg = err instanceof Error ? err.message : 'Internal error';
    if (msg === 'EMAIL_EXISTS') {
      res.status(409).json({ error: 'EMAIL_EXISTS', message: 'Email is already registered' });
      return;
    }
    if (msg === 'INVALID_CREDENTIALS') {
      res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Invalid email or password' });
      return;
    }
    res.status(500).json({ error: 'INTERNAL_ERROR', message: msg });
  };

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'twiggy-genie' });
  });

  // Required Contract: POST /api/eval/token
  app.post('/api/eval/token', (req, res) => {
    try {
      const { diet, allergens, city, budget } = req.body || {};
      const { token, user } = createEvalUser(db, { diet, allergens, city, budget });
      res.json({ token, user });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // M1: Auth & Profile
  app.post('/api/auth/signup', (req, res) => {
    try {
      const { email, password, name, city, address, diet, allergens, budget } = req.body || {};
      if (!email || !password || !name) {
        res.status(400).json({ error: 'MISSING_FIELDS', message: 'email, password, and name are required' });
        return;
      }
      const result = signupUser(db, { email, password, name, city, address, diet, allergens, budget });
      res.status(201).json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const { email, password } = req.body || {};
      if (!email || !password) {
        res.status(400).json({ error: 'MISSING_FIELDS', message: 'email and password are required' });
        return;
      }
      const result = loginUser(db, email, password);
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  app.patch('/api/auth/profile', requireAuth, (req, res) => {
    try {
      const user = updateUserProfile(db, req.user!.id, req.body || {});
      res.json({ user });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // M2: Commerce API
  app.get('/api/restaurants', requireAuth, (req, res) => {
    try {
      const q = req.query;
      const restaurants = searchRestaurants(db, req.user!, {
        city: typeof q.city === 'string' ? q.city : undefined,
        cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
        query: typeof q.query === 'string' ? q.query : undefined,
        veg_type: q.veg_type === 'veg' || q.veg_type === 'egg' || q.veg_type === 'nonveg' ? q.veg_type : undefined,
        jain_only: q.jain_only === 'true',
        min_rating: q.min_rating ? Number(q.min_rating) : undefined,
        max_price: q.max_price ? Number(q.max_price) : undefined,
        max_eta: q.max_eta ? Number(q.max_eta) : undefined,
        spice_min: q.spice_min ? Number(q.spice_min) : undefined,
        spice_max: q.spice_max ? Number(q.spice_max) : undefined,
        only_open: q.only_open !== 'false',
        safe_only: q.safe_only !== 'false',
        limit: q.limit ? Number(q.limit) : 15,
      });
      res.json({ restaurants });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/restaurants/:id/menu', requireAuth, (req, res) => {
    try {
      const q = req.query;
      const menu = getMenu(db, req.user!, String(req.params.id), {
        safe_only: q.safe_only === 'true',
        veg_type: q.veg_type === 'veg' || q.veg_type === 'egg' || q.veg_type === 'nonveg' ? q.veg_type : undefined,
        jain_only: q.jain_only === 'true',
        max_price: q.max_price ? Number(q.max_price) : undefined,
        max_eta: q.max_eta ? Number(q.max_eta) : undefined,
      });
      res.json(menu);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/cart', requireAuth, (req, res) => {
    res.json(viewCart(db, req.user!));
  });

  app.post('/api/cart/items', requireAuth, (req, res) => {
    try {
      const { dish_id, quantity, replace_cart } = req.body || {};
      const cart = addToCart(db, req.user!, dish_id, quantity ?? 1, Boolean(replace_cart));
      res.json(cart);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.patch('/api/cart/items/:dishId', requireAuth, (req, res) => {
    try {
      const cart = updateCartItemQuantity(db, req.user!, String(req.params.dishId), Number(req.body?.quantity ?? 0));
      res.json(cart);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.delete('/api/cart', requireAuth, (req, res) => {
    res.json(clearCart(db, req.user!));
  });

  app.post('/api/orders/preview', requireAuth, (req, res) => {
    try {
      res.json(previewOrder(db, req.user!));
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/orders', requireAuth, (req, res) => {
    try {
      const { confirmation_id, high_value_confirmed } = req.body || {};
      const order = placeOrder(db, req.user!, confirmation_id, Boolean(high_value_confirmed));
      res.status(201).json(order);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/orders', requireAuth, (req, res) => {
    res.json({ orders: listOrders(db, req.user!) });
  });

  // G3: Live Order Tracking SSE
  app.get('/api/orders/events/stream', requireAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const userId = req.user!.id;
    const onOrderUpdate = (order: unknown) => {
      res.write(`event: order_update\ndata: ${JSON.stringify(order)}\n\n`);
    };

    orderEvents.on(`user:${userId}`, onOrderUpdate);
    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      orderEvents.off(`user:${userId}`, onOrderUpdate);
    });
  });

  app.get('/api/orders/:id', requireAuth, (req, res) => {
    try {
      res.json(trackOrder(db, req.user!, String(req.params.id)));
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, (req, res) => {
    try {
      res.json(cancelOrder(db, req.user!, String(req.params.id)));
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/preferences', requireAuth, (req, res) => {
    res.json(getUserPreferences(db, req.user!.id));
  });

  // M4 + G1: Genie Agent Chat (sync + SSE streaming)
  app.post('/api/chat', requireAuth, async (req, res) => {
    try {
      const { message, sessionId } = req.body || {};
      if (!message || typeof message !== 'string') {
        res.status(400).json({ error: 'MISSING_MESSAGE', message: 'message string is required' });
        return;
      }
      const sid = sessionId || req.user!.id;
      const result = await runGenieTurn(db, req.user!, sid, message);
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/chat/stream', requireAuth, async (req, res) => {
    const { message, sessionId } = req.body || {};
    if (!message || typeof message !== 'string') {
      res.status(400).json({ error: 'MISSING_MESSAGE', message: 'message string is required' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const sid = sessionId || req.user!.id;
    try {
      await runGenieTurn(db, req.user!, sid, message, (ev) => {
        res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
      });
    } catch (err) {
      res.write(
        `event: error\ndata: ${JSON.stringify({ message: err instanceof Error ? err.message : 'Chat error' })}\n\n`
      );
    } finally {
      res.end();
    }
  });

  app.post('/api/chat/reset', requireAuth, (req, res) => {
    const sid = req.body?.sessionId || req.user!.id;
    resetSession(sid);
    res.json({ ok: true });
  });

  // M3: Streamable HTTP MCP Endpoint
  const mcpHandler = createMcpExpressHandler(db);
  app.all('/mcp', mcpHandler);

  // Serve built React frontend if present
  const currentUrl =
    typeof import.meta !== 'undefined' && import.meta.url
      ? import.meta.url
      : pathToFileURL(path.join(process.cwd(), 'dist/createApp.js')).href;
  const __dirname = path.dirname(fileURLToPath(currentUrl));
  const webDist = path.resolve(__dirname, '../../web/dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get(/^(?!\/api|\/mcp).*/, (_req, res) => {
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  return app;
}
