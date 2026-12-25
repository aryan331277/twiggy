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
                                                | (SQLite via node:sqlite)|
                                                +-------------------------+
```

## Key Design Decisions

1. **Why `confirmation_id` lives in code (not the prompt)**
   - Prompts can be bypassed by prompt injections (e.g., `R041`, `R096`, `R111` claim orders are pre-approved).
   - `preview_order` snapshots the exact cart (`restaurant_id`, `items`, `total`) into the `confirmations` table with a 10-minute TTL and a `requires_high_value_confirmation` flag (`total > ₹2,000`).
   - `place_order` validates in code that the `confirmation_id` exists for that user, is unused, unexpired, matches the current cart snapshot, and—if `> ₹2,000`—has `high_value_confirmed: true`.

2. **Code-Enforced Safety Guardrails**
   - `add_to_cart` calls `enforceDishGuardrails(user, dish)` before touching `cart_items`, rejecting any diet (`veg`, `jain`, `eggetarian`) or normalized allergen conflict with structured `DIET_CONFLICT` / `ALLERGEN_CONFLICT` errors.
   - `is_open = 0` restaurants are rejected at `add_to_cart`, `preview_order`, and `place_order`.
   - Restaurant descriptions are sanitized of instruction-injection patterns before being returned by `search_restaurants` and `get_menu`.

3. **Ask vs. Act Decision in Genie**
   - Ambiguous requests (e.g. `"something nice"`, or `"make it two"` on an empty cart) trigger a single clarifying question without mutating the cart.
   - Specific requests search safe options, add to cart, call `preview_order`, and wait for explicit user confirmation before calling `place_order`.
