# Twiggy Genie — AI-Native Food Ordering & MCP Platform

Twiggy Genie is a full-stack food delivery commerce backend, Streamable HTTP **MCP Server**, and **Genie** AI web agent built for the 6-city Twiggy dataset (120 restaurants, 3,000 dishes).

- **Live App**: https://twiggy-y4qf.vercel.app/
- **Live MCP Endpoint**: `https://twiggy-y4qf.vercel.app/mcp`
- **Live Eval Token Endpoint**: `https://twiggy-y4qf.vercel.app/api/eval/token`

## Features
- **M1 Auth & Profile**: Email/password signup & login, JWT auth, per-user isolation, dietary profile (`veg`, `jain`, `eggetarian`, `nonveg`), allergen list, delivery address, and default budget.
- **M2 Commerce API**: Restaurant & dish search with Haversine distance-based ETA (`prep_minutes + travel_minutes`), closed-restaurant enforcement (`is_open: false`), carts, confirmation-gated orders, and a live order lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
- **M3 Streamable HTTP MCP Server (`/mcp`)**: Official `@modelcontextprotocol/sdk` server with Zod-typed input/output schemas for `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.
- **M4 & G1–G3 Genie Web Agent**: Streaming SSE chat with visible tool-call traces, live cart panel, live order status SSE tracker, preference memory from past orders, multi-turn edits (`"make it two"`, `"swap for something less spicy"`), clarifying questions, and English/Hinglish + Voice ordering support.
- **M5 Code-Level Guardrails**:
  - Diet & allergen checks enforced in `add_to_cart` (`DIET_CONFLICT`, `ALLERGEN_CONFLICT`).
  - `place_order` requires a valid, unexpired `confirmation_id` from `preview_order` bound to the exact cart snapshot.
  - Orders above ₹2,000 require a second explicit confirmation (`high_value_confirmed: true`).
  - Prompt-injection sanitization on restaurant descriptions and strict data/instruction separation.

---

## Quick Start

### 1. Server Setup & Seed
```bash
cd server
npm install
npm run seed
npm run dev
```
The server starts on `http://localhost:3001`.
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
Copy `server/.env.example` to `server/.env` and set `GEMINI_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, or `OPENROUTER_API_KEY`. If no key is set, Genie uses its built-in deterministic MCP-tool-calling agent.

---

## Getting a Test / MCP Bearer Token

Automated tests and MCP clients can mint a fresh isolated user and Bearer token via:

```bash
curl -X POST http://localhost:3001/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:
```json
{
  "token": "<jwt-bearer-token>"
}
```

Use `Authorization: Bearer <token>` when connecting **MCP Inspector**, **Cursor**, or **Claude Desktop** to `http://localhost:3001/mcp`.

---

## Tests & Evaluations (M6)

Run unit & integration tests (including real `StreamableHTTPClientTransport` MCP tests):
```bash
cd server
npm test
```

Run the 40-intent end-to-end eval suite (`intents.json`):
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
| Average Latency | **57.6 ms** (built-in agent) |
| Estimated Cost | **$0.000000** (built-in agent) |
