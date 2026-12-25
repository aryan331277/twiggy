# Twiggy Genie — Architecture

## System Overview

```
+-------------------+       SSE / REST        +---------------------------+
|   Genie Web App   | <---------------------> |   Express API & Genie     |
| (React + Vite)    |                         |   Agent (/api/chat/stream)|
+-------------------+                         +-------------+-------------+
                                                            |
+-------------------+   Streamable HTTP (/mcp)              | InMemoryTransport
| External MCP      | <-----------------------> +-----------v-------------+
| Clients (Cursor,  |   Bearer <JWT>            |   Twiggy MCP Server     |
| Claude, Inspector)|                           |   (8 Typed Zod Tools)   |
+-------------------+                           +-----------+-------------+
                                                            |
                                                +-----------v-------------+
                                                | Commerce + Guardrails   |
                                                | (SQLite + sql.js fallback)|
                                                +-------------------------+
```

## Data Model

Defined in [`server/src/db/database.ts`](./server/src/db/database.ts) with foreign-key enforcement (`PRAGMA foreign_keys = ON`):

- **`users`**: `id`, `email` (unique), `password_hash` (`scrypt`), `name`, `city`, `address`, `lat`, `lng`, `diet` (`veg` | `jain` | `eggetarian` | `nonveg`), `allergens` (JSON array), `budget`, `is_eval`, `created_at`.
- **`restaurants`**: `id` (`R001`–`R120`), `name`, `city` (indexed), `cuisine` (indexed), `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band`.
- **`dishes`**: `id` (`D0001`–`D3000`), `restaurant_id` (FK → `restaurants`, indexed), `name`, `veg_type` (indexed), `jain_friendly`, `spice_level` (`0–5`), `allergens` (JSON array), `price`, `prep_minutes`, `rating`.
- **`carts` & `cart_items`**: One cart per `user_id` (`carts.user_id` unique FK → `users`), bound to a single `restaurant_id` at a time, with `cart_items(cart_id, dish_id)` unique constraint.
- **`confirmations`**: `id`, `user_id` (FK → `users`), `cart_snapshot` (JSON of `restaurant_id`, `items`, `total`), `total_amount`, `requires_high_value_confirmation` (`total > 2000`), `expires_at` (10-minute TTL), `used`, `created_at`.
- **`orders`**: `id`, `user_id` (FK → `users`, indexed), `restaurant_id`, `restaurant_name`, `items_json`, `total_amount`, `delivery_address`, `eta_minutes`, `status` (`PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED` | `CANCELLED`), `created_at`, `updated_at`.
- **`user_preferences`**: `user_id` (PK/FK → `users`), `favorite_dishes`, `favorite_cuisines`, `last_restaurant_id`, `updated_at` (powers G2 preference memory).

## Key Design Decisions

1. **Why `confirmation_id` lives in code (not the prompt)**
   - Prompts can be bypassed by prompt injections (e.g., `R041`, `R096`, `R111` claim orders are pre-approved).
   - `preview_order` snapshots the exact cart (`restaurant_id`, `items`, `total`) into the `confirmations` table with a 10-minute TTL and a `requires_high_value_confirmation` flag (`total > ₹2,000`).
   - `place_order` validates in code that the `confirmation_id` exists for that user, is unused, unexpired, matches the current cart snapshot (`CART_CHANGED`), passes current diet/allergen checks, and—if `> ₹2,000`—has `high_value_confirmed: true`.

2. **Code-Enforced Safety Guardrails**
   - `add_to_cart`, `updateCartItemQuantity`, `preview_order`, and `place_order` enforce `enforceDishGuardrails(user, dish)`, rejecting any diet (`veg`, `jain`, `eggetarian`) or normalized allergen conflict with structured `DIET_CONFLICT` / `ALLERGEN_CONFLICT` errors.
   - `is_open = 0` restaurants are rejected at `add_to_cart`, `preview_order`, and `place_order`.
   - Restaurant descriptions are sanitized of instruction-injection patterns before being returned by `search_restaurants` and `get_menu`.

3. **Ask vs. Act Decision in Genie**
   - Greetings and off-topic non-food prompts are answered politely without touching the cart.
   - Ambiguous requests (e.g., `"something nice"`, or `"make it two"` on an empty cart) trigger a single clarifying question without mutating the cart.
   - Specific safe requests search via MCP, add to cart, call `preview_order`, and wait for explicit user confirmation before calling `place_order`.

## Trade-offs

- **SQLite (`node:sqlite` + `sql.js` fallback) vs. Managed Postgres**: Chose embedded SQLite seeded from bundled TypeScript dataset modules (`server/src/data/`) for zero-config local setup and fast in-memory tests, with an automatic `sql.js` WASM fallback and `/tmp/twiggy.db` + signed-JWT user rehydration on Vercel. Trade-off: in Vercel serverless, `/tmp` state and in-memory chat sessions are scoped to a warm container rather than shared across separate cold instances (for horizontal multi-region persistence, Postgres/Neon would be preferred).
- **Stateless `StreamableHTTPServerTransport` vs. Sticky MCP Sessions**: Using `sessionIdGenerator: undefined` lets any HTTP MCP request authenticate cleanly with `Authorization: Bearer <JWT>` without session-affinity issues in serverless environments. Trade-off: server-initiated unsolicited `GET /mcp` SSE notifications are omitted in stateless mode; live order tracking is instead pushed via `/api/orders/events/stream`.
- **Dual LLM + Deterministic MCP Agent vs. LLM-Only**: Genie supports Gemini, OpenAI, Groq, and OpenRouter tool calling, and falls back to a deterministic MCP-tool-calling agent when no API key is configured or rate limits (`429`) occur. Trade-off: deterministic parsing handles structured English/Hinglish intents reliably at zero cost, while open-ended conversational nuance is stronger when an LLM key is enabled.
