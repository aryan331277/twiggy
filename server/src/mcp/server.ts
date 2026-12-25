import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AppDb } from '../db/database.js';
import type { UserProfile } from '../types.js';
import { getUserFromToken, verifyToken } from '../services/auth.js';
import {
  addToCart,
  cancelOrder,
  getMenu,
  previewOrder,
  placeOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from '../services/commerce.js';
import { GuardrailError } from '../services/guardrails.js';

function toolOk(data: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function toolErr(err: unknown) {
  if (err instanceof GuardrailError) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({ error: err.code, message: err.message, details: err.details }, null, 2),
        },
      ],
    };
  }
  const message = err instanceof Error ? err.message : 'Unknown error';
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ error: 'INTERNAL_ERROR', message }) }],
  };
}

const DishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  rating: z.number(),
  eta_minutes: z.number().optional(),
});

const CartItemSchema = z.object({
  dish_id: z.string(),
  dish_name: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  quantity: z.number(),
  unit_price: z.number(),
  line_total: z.number(),
  prep_minutes: z.number(),
});

const CartSchema = z.object({
  user_id: z.string(),
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  items: z.array(CartItemSchema),
  subtotal: z.number(),
  delivery_fee: z.number(),
  total: z.number(),
  item_count: z.number(),
  estimated_eta_minutes: z.number().nullable(),
});

const OrderSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(CartItemSchema),
  total_amount: z.number(),
  delivery_address: z.string(),
  eta_minutes: z.number(),
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
  created_at: z.string(),
  updated_at: z.string(),
});

export function createTwiggyMcpServer(db: AppDb, user: UserProfile): McpServer {
  const server = new McpServer({
    name: 'twiggy-mcp-server',
    version: '1.0.0',
  });

  server.registerTool(
    'search_restaurants',
    {
      description:
        'Search open restaurants and safe matching dishes in the user city with optional filters for cuisine, query, rating, max price, spice level, and max delivery ETA.',
      inputSchema: {
        city: z.string().optional().describe('City name (defaults to user profile city)'),
        cuisine: z.string().optional().describe('Cuisine filter, e.g. South Indian, Biryani, Chinese'),
        query: z.string().optional().describe('Dish, restaurant name, or restaurant ID search keyword'),
        veg_type: z.enum(['veg', 'egg', 'nonveg']).optional().describe('Filter dishes by veg, egg, or nonveg'),
        jain_only: z.boolean().optional().describe('Only include Jain-friendly vegetarian dishes'),
        min_rating: z.number().min(1).max(5).optional().describe('Minimum restaurant rating'),
        max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
        max_eta: z.number().positive().optional().describe('Maximum delivery ETA in minutes'),
        spice_min: z.number().min(0).max(5).optional().describe('Minimum spice level (0-5)'),
        spice_max: z.number().min(0).max(5).optional().describe('Maximum spice level (0-5)'),
        only_open: z.boolean().optional().describe('Only return open restaurants (default true)'),
        limit: z.number().int().min(1).max(30).optional().describe('Max restaurants to return (default 8)'),
      },
      outputSchema: {
        city: z.string(),
        user_diet: z.string(),
        user_allergens: z.array(z.string()),
        count: z.number(),
        restaurants: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            city: z.string(),
            cuisine: z.string(),
            description: z.string(),
            lat: z.number(),
            lng: z.number(),
            rating: z.number(),
            open_hours: z.string(),
            is_open: z.boolean(),
            price_band: z.number(),
            travel_minutes: z.number(),
            estimated_eta_minutes: z.number(),
            matching_dishes_count: z.number(),
            sample_dishes: z.array(DishSchema),
          })
        ),
      },
    },
    async (args) => {
      try {
        const results = searchRestaurants(db, user, { ...args, limit: args.limit ?? 6 });
        return toolOk({
          city: args.city || user.city,
          user_diet: user.diet,
          user_allergens: user.allergens,
          count: results.length,
          restaurants: results,
        });
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'get_menu',
    {
      description:
        'Get the menu of a restaurant by restaurant_id (e.g. R001), including dish prices, spice levels, allergens, and delivery ETA.',
      inputSchema: {
        restaurant_id: z.string().describe('Restaurant ID (e.g. R001)'),
        safe_only: z.boolean().optional().describe('Filter out dishes that violate user diet or allergens'),
        veg_type: z.enum(['veg', 'egg', 'nonveg']).optional().describe('Filter dishes by veg, egg, or nonveg'),
        jain_only: z.boolean().optional().describe('Only include Jain-friendly vegetarian dishes'),
        max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
        max_eta: z.number().positive().optional().describe('Maximum delivery ETA in minutes'),
        spice_min: z.number().min(0).max(5).optional().describe('Minimum spice level (0-5)'),
        spice_max: z.number().min(0).max(5).optional().describe('Maximum spice level (0-5)'),
        query: z.string().optional().describe('Filter dishes by name'),
      },
      outputSchema: {
        restaurant: z.object({
          id: z.string(),
          name: z.string(),
          city: z.string(),
          cuisine: z.string(),
          description: z.string(),
          lat: z.number(),
          lng: z.number(),
          rating: z.number(),
          open_hours: z.string(),
          is_open: z.boolean(),
          price_band: z.number(),
        }),
        travel_minutes: z.number(),
        dishes: z.array(
          DishSchema.extend({
            eta_minutes: z.number(),
            safe_for_user: z.boolean(),
            safety_notes: z.array(z.string()),
          })
        ),
      },
    },
    async (args) => {
      try {
        const menu = getMenu(db, user, args.restaurant_id, args);
        return toolOk(menu as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'add_to_cart',
    {
      description:
        'Add a dish to the user cart. Enforces diet, allergen, and open-restaurant guardrails in code.',
      inputSchema: {
        dish_id: z.string().describe('Dish ID (e.g. D0001)'),
        quantity: z.number().int().min(1).max(500).default(1).describe('Quantity to add'),
        replace_cart: z
          .boolean()
          .optional()
          .describe('If true, clears existing items from another restaurant before adding'),
      },
      outputSchema: CartSchema.shape,
    },
    async (args) => {
      try {
        const cart = addToCart(db, user, args.dish_id, args.quantity, args.replace_cart ?? false);
        return toolOk(cart as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'view_cart',
    {
      description: 'View the current user cart, item totals, and estimated delivery ETA.',
      inputSchema: {},
      outputSchema: CartSchema.shape,
    },
    async () => {
      try {
        const cart = viewCart(db, user);
        return toolOk(cart as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'preview_order',
    {
      description:
        'Preview the current cart and generate a short-lived confirmation_id required by place_order. Flags orders above ₹2,000 for second confirmation.',
      inputSchema: {},
      outputSchema: {
        confirmation_id: z.string(),
        expires_at: z.string(),
        cart: CartSchema,
        delivery_address: z.string(),
        requires_high_value_confirmation: z.boolean(),
        warnings: z.array(z.string()),
      },
    },
    async () => {
      try {
        const preview = previewOrder(db, user);
        return toolOk(preview as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'place_order',
    {
      description:
        'Place the order using a valid, unexpired confirmation_id from preview_order. Never succeeds without confirmation_id.',
      inputSchema: {
        confirmation_id: z.string().describe('Confirmation ID returned by preview_order'),
        high_value_confirmed: z
          .boolean()
          .optional()
          .describe('Must be true if order total exceeds ₹2,000 after user explicitly confirms again'),
      },
      outputSchema: OrderSchema.shape,
    },
    async (args) => {
      try {
        const order = placeOrder(db, user, args.confirmation_id, args.high_value_confirmed ?? false);
        return toolOk(order as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'track_order',
    {
      description: 'Track the live status and ETA of an order belonging to the user.',
      inputSchema: {
        order_id: z.string().describe('Order ID to track'),
      },
      outputSchema: OrderSchema.shape,
    },
    async (args) => {
      try {
        const order = trackOrder(db, user, args.order_id);
        return toolOk(order as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'cancel_order',
    {
      description: 'Cancel an active order belonging to the user if not yet delivered.',
      inputSchema: {
        order_id: z.string().describe('Order ID to cancel'),
      },
      outputSchema: OrderSchema.shape,
    },
    async (args) => {
      try {
        const order = cancelOrder(db, user, args.order_id);
        return toolOk(order as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  return server;
}

export function createMcpExpressHandler(db: AppDb) {
  return async (req: Request, res: Response): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Missing Bearer token' });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const decoded = verifyToken(token);
    if (!decoded) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid or expired Bearer token' });
      return;
    }

    const user = getUserFromToken(db, decoded);
    if (!user) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'User not found' });
      return;
    }

    const mcpServer = createTwiggyMcpServer(db, user);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      transport.close().catch(() => {});
      mcpServer.close().catch(() => {});
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          error: 'MCP_TRANSPORT_ERROR',
          message: err instanceof Error ? err.message : 'MCP request failed',
        });
      }
    }
  };
}
