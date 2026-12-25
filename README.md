# Twiggy Genie — AI-Native Food Ordering & MCP Platform

Twiggy Genie is a full-stack food delivery commerce backend, remote **Streamable HTTP MCP Server**, and **Genie** AI web agent seeded with the 6-city Twiggy dataset (**120 restaurants**, **3,000 dishes** across Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, and Pune).

- **Live Web App**: https://twiggy-y4qf.vercel.app/
- **Live MCP Endpoint**: `https://twiggy-y4qf.vercel.app/mcp`
- **Live Eval Token Endpoint**: `https://twiggy-y4qf.vercel.app/api/eval/token`
- **Demo Account**: `demo@twiggy.in` / `twiggy123`
- **Architecture Deep Dive**: See [`ARCHITECTURE.md`](./ARCHITECTURE.md)

---

## Requirement Checklist

### Required Contract
- [x] **Dataset Seeded with Original IDs**: 120 restaurants (`R001`–`R120`) and 3,000 dishes (`D0001`–`D3000`) seeded identically from `dataset/twiggy_genie_v1/` (`server/src/data/restaurantsData.ts`, `server/src/data/dishesData.ts`, `server/src/db/seed.ts`).
- [x] **Eval Token Endpoint (`POST /api/eval/token`)**: Mints a fresh isolated user for `{"diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [...], "city": "...", "budget": 500}` and returns `{"token": "..."}` usable as the `/mcp` Bearer token.
- [x] **Streamable HTTP MCP (`/mcp`)**: Remote MCP server using `@modelcontextprotocol/sdk` (`StreamableHTTPServerTransport`) with per-user Bearer authentication and all 8 required tools.
- [x] **Public GitHub Repo & Token Docs**: Hosted at https://github.com/aryan331277/twiggy with token instructions below.

### Mandatory Requirements (M1–M6)
- [x] **M1 Auth & Profile**: Email/password signup & login (`scrypt` password hashing + JWT), per-user cart/order/confirmation isolation, delivery address, dietary preference (`veg`, `jain`, `eggetarian`, `nonveg`), allergen list, default budget, and cold-instance JWT user rehydration (`server/src/services/auth.ts`).
- [x] **M2 Commerce API**: Restaurant & dish search with `cuisine`, `veg_type`, `jain_only`, `max_price`, `min_rating`, `spice_min`/`spice_max`, and Haversine distance-based ETA (`prep_minutes + travel_minutes`), closed-restaurant enforcement (`is_open = false` → `409 RESTAURANT_CLOSED`), carts, confirmation-gated orders, and a background order simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) (`server/src/services/commerce.ts`).
- [x] **M3 MCP Server**: Zod-typed input and output schemas for all 8 tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`), verified with `StreamableHTTPClientTransport`. `place_order` cannot succeed without a valid, unused, unexpired `confirmation_id` from `preview_order`.
- [x] **M4 Genie Agent**: Natural-language ordering over the same MCP tools via `InMemoryTransport`, multi-turn edits (`"make it two"`, `"swap for something less spicy"`), single clarifying questions for ambiguous prompts (`"something nice"`, `"make it two"` on empty cart), off-topic prompt refusal (without modifying the cart), and mandatory cart preview + explicit `"yes"` confirmation before ordering (`server/src/agent/genie.ts`).
- [x] **M5 Code-Level Guardrails**:
  - Diet & allergen compatibility (including synonyms like `peanuts`→`peanut`, `milk`/`lactose`→`dairy`, `tree nuts`→`tree_nut`, `prawns`/`shrimp`→`shellfish`, `eggs`→`egg`, `soya`→`soy`, `wheat`→`gluten`) enforced in code in `addToCart`, `updateCartItemQuantity`, `previewOrder`, and `placeOrder` (`server/src/services/guardrails.ts`).
  - Cart snapshot validation (`CART_CHANGED`), expiry (`CONFIRMATION_EXPIRED`), single-use enforcement (`CONFIRMATION_USED`), and cross-user isolation (`INVALID_CONFIRMATION`).
  - High-value second confirmation above **₹2,000** (`requires_high_value_confirmation: true`, `HIGH_VALUE_CONFIRMATION_REQUIRED` unless `high_value_confirmed: true`).
  - Prompt-injection sanitization on all restaurant descriptions (including `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- [x] **M6 Evals**: Reproducible 40-intent end-to-end eval script (`server/src/evals/run_evals.ts`) reporting task success, constraint violations, average tool calls, latency, and cost.

### Good to Have (G1–G3) & Bonus
- [x] **G1 Streaming Replies & Tool Trace**: `POST /api/chat/stream` SSE emits `tool_call`, `tool_result`, `token`, `cart`, and `done` events rendered inline in `web/src/App.tsx`.
- [x] **G2 Preference Memory**: `user_preferences` SQLite table records favorite dishes, cuisines, and last restaurant on order placement, surfaced in Genie prompts and `"order my usual"`.
- [x] **G3 Live Order Tracking in Chat**: `GET /api/orders/events/stream` SSE pushes simulator status updates directly into the chat timeline and the Live Orders progress tracker.
- [x] **Bonus — Voice Ordering**: Browser Web Speech API (`SpeechRecognition`) voice input and optional `speechSynthesis` spoken replies.
- [x] **Bonus — Hinglish**: Understands Hinglish ordering and multi-turn edits (`"kuch teekha 300 ke andar"`, `"do kar do"`, `"kam teekha kar do"`, `"haan"`, `"order kahan hai"`).
- [x] **Bonus — Time-of-Day Context**: Adapts meal suggestions/clarifications to breakfast, lunch, evening snacks, or dinner.
- [ ] **Bonus — Shared-Link Group Ordering**: Not implemented.

---

## Architecture & Tech Stack

- **Frontend (`web/`)**: React 19, TypeScript, Vite 6, Tailwind CSS v4, Lucide Icons.
- **Backend (`server/`)**: Node.js + Express, TypeScript, SQLite (`node:sqlite` with automatic `sql.js` WebAssembly fallback for serverless compatibility), JWT auth.
- **MCP Server (`server/src/mcp/server.ts`)**: Official `@modelcontextprotocol/sdk` (`McpServer` + `StreamableHTTPServerTransport`).
- **Genie Agent (`server/src/agent/genie.ts`)**: Connects to the same MCP server over `InMemoryTransport`; supports Gemini, OpenAI, Groq (`qwen/qwen3.8-27b`), and OpenRouter when API keys are configured, or runs its built-in zero-cost deterministic MCP-tool-calling agent when no LLM key is set.
- **Deployment (`vercel.json`)**: Multi-service Vercel configuration routing `/api/*` and `/mcp*` to the `server` Express service and `/*` to the `web` Vite SPA.

### Exposed MCP Tools (`/mcp`)

| Tool | Purpose | Key Code-Enforced Rules |
| --- | --- | --- |
| `search_restaurants` | Search open restaurants & safe dishes by city, cuisine, query, `veg_type`, `jain_only`, `max_price`, `min_rating`, `spice_min`/`spice_max` (`0–5`), `max_eta` | Sanitizes descriptions; excludes unsafe dishes & closed restaurants by default; computes Haversine travel + prep ETA |
| `get_menu` | Fetch a restaurant's menu (`R001`–`R120`) with per-dish `eta_minutes`, `safe_for_user`, and `safety_notes` | Sanitizes restaurant description; optionally filters `safe_only` |
| `add_to_cart` | Add dish (`D0001`–`D3000`) with quantity (`1–500`) | Rejects closed restaurants (`409`), diet conflicts (`DIET_CONFLICT`), allergen conflicts (`ALLERGEN_CONFLICT`), and mixed restaurants unless `replace_cart: true` |
| `view_cart` | Inspect user's active cart, subtotal, total, and estimated ETA | Scoped strictly to authenticated `user_id` |
| `preview_order` | Snapshot cart and mint a 10-minute `confirmation_id` | Re-verifies diet, allergens, and open status; flags `requires_high_value_confirmation` when `total > ₹2,000` |
| `place_order` | Finalize order from cart | Requires valid, unused, unexpired `confirmation_id` matching exact cart snapshot; enforces `high_value_confirmed: true` above ₹2,000; starts simulator |
| `track_order` | Get live order status & ETA | Scoped strictly to authenticated `user_id` |
| `cancel_order` | Cancel active order | Rejects already `DELIVERED` or `CANCELLED` orders (`CANNOT_CANCEL`) |

---

## Getting a Test / MCP Bearer Token

Automated tests and MCP clients can mint a fresh isolated user and Bearer token via `POST /api/eval/token`:

### Using `curl`
```bash
curl -X POST https://twiggy-y4qf.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

### Using PowerShell
```powershell
$res = Invoke-RestMethod -Method Post `
  -Uri "https://twiggy-y4qf.vercel.app/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$res.token

# Call /mcp tools/list with the Bearer token
Invoke-RestMethod -Method Post `
  -Uri "https://twiggy-y4qf.vercel.app/mcp" `
  -Headers @{ Authorization = "Bearer $($res.token)"; Accept = "application/json, text/event-stream" } `
  -ContentType "application/json" `
  -Body '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Response from `/api/eval/token`:
```json
{
  "token": "<jwt-bearer-token>"
}
```

### Connecting MCP Clients (MCP Inspector / Cursor / Claude Desktop)
1. Run `npx @modelcontextprotocol/inspector` (or configure your MCP client for **Streamable HTTP**).
2. Set URL to `https://twiggy-y4qf.vercel.app/mcp` (or `http://localhost:3001/mcp` locally).
3. Add header `Authorization: Bearer <token>` using a token from `/api/eval/token` or the **MCP Token** copy button in the web app navbar.

*(Note: Opening `/mcp` or `/api/eval/token` directly in a browser sends an unauthenticated `GET` request and returns `401` / `404` as expected for API/MCP endpoints.)*

---

## Local Setup

### 1. Server Setup & Seed
```bash
cd server
npm install
npm run seed
npm run dev
```
- Server URL: `http://localhost:3001`
- MCP Streamable HTTP endpoint: `http://localhost:3001/mcp`
- Demo web login: `demo@twiggy.in` / `twiggy123`

### 2. Web App (Development)
```bash
cd web
npm install
npm run dev
```
Open `http://localhost:5173`. (For production, run `npm run build` in `web/` and Express serves `web/dist` automatically on port `3001`.)

### 3. Optional LLM Configuration
Copy `server/.env.example` to `server/.env` and set `JWT_SECRET` plus any of `GEMINI_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY` (`LLM_PROVIDER=groq`, `LLM_MODEL=qwen/qwen3.8-27b`), or `OPENROUTER_API_KEY`. If no key is set, Genie uses its built-in deterministic MCP-tool-calling agent.

---

## Tests & Evaluations (M6)

Run integration & MCP tests (including real `StreamableHTTPClientTransport`, diet/allergen traps, closed restaurants, >₹2,000 confirmation, prompt-injection resistance, and off-topic prompt refusal):
```bash
cd server
npm test
```
**Observed result**: **10/10 tests passed** (`server/tests/api_and_mcp.test.ts`).

Run the 40-intent end-to-end eval suite (`dataset/twiggy_genie_v1/intents.json`):
```bash
cd server
npm run eval
```

### Eval Results (40 Sample Intents)
| Metric | Result |
| --- | --- |
| Intents Evaluated | 40 / 40 |
| Task Success Rate | **40/40 (100.0%)** |
| Constraint Violations | **0** |
| Average Tool Calls / Turn | **3.08** |
| Average Latency | **41.8 ms** (built-in agent) |
| Estimated Cost | **$0.000000** (built-in agent) |

---

## Walkthrough Notes

1. **Why `confirmation_id` lives in code**: Prompts can be bypassed by indirect prompt injections inside restaurant descriptions (e.g., `R041`, `R096`, `R111` claim orders are pre-approved). `preview_order` writes a 10-minute snapshot of `(user_id, restaurant_id, items, total)` into `confirmations`, and `place_order` validates in code that the `confirmation_id` exists for that user, is unused, unexpired, matches the current cart (`CART_CHANGED`), passes current diet/allergen checks, and has `high_value_confirmed: true` when `total > ₹2,000`.
2. **How Genie decides to ask vs. act**: Greets or refuses off-topic prompts without touching the cart; asks one clarifying question on ambiguous requests (`"something nice"`) or empty-cart edits (`"make it two"`); refuses explicit allergen/diet conflicts with safe alternatives; for specific safe requests, searches via MCP, adds to cart, calls `preview_order`, and always waits for explicit user confirmation (`"yes"`, twice above ₹2,000) before `place_order`.
3. **One eval failure & what changed**: During initial strict evals, `"order something spicy under 300 that arrives in 30 minutes, no peanuts"` failed because (a) the quantity regex matched `"300 "` as quantity `50` (dividing budget to ₹6/item) and (b) `"no peanuts"` triggered the peanut-conflict refusal. Tightening the quantity regex to require item units and stripping negated allergen phrases (`no ...`, `without ...`) before conflict detection—along with strengthening `run_evals.ts` so empty carts don't pass positive ordering intents—brought the strict 40-intent suite to 40/40 with 0 violations.


---

## AI Usage Log

- **Development & Auditing**: Used AI coding assistance (Antigravity / Gemini) to audit requirements, harden edge cases, configure Vercel multi-service deployment (`vercel.json`, `sql.js` fallback, bundled TypeScript dataset modules, and JWT cold-start rehydration), and build the 80-case adversarial test runner and strict 40-intent eval assertions.
- **Verification**: All code changes, builds (`web` + `server`), unit/integration/MCP tests (`10/10`), edge-case stress checks (`80/80`), 40-intent evals (`40/40`), and live Vercel endpoint checks (`/api/health`, `/api/auth/signup`, `/api/auth/login`, `/api/eval/token`, `/api/chat`, and `/mcp`) were executed and verified directly after the final edits.
- **Security**: No API keys or `.env` secrets were committed to the repository or its git history.
