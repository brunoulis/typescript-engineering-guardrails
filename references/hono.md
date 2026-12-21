# Hono profile

- Hono is an HTTP framework, NOT a reason to invent 5 layers. Keep standard endpoints **linear top-to-bottom** inside the route handler (validate → auth/tenant → direct Drizzle/SQL query → response). Extract plain domain functions only when a business rule is genuinely complex or shared by a real 2nd caller (job, webhook, CLI, another route).
- Validate query, params, body and headers at ingress with `validator`/`zValidator` or existing standard-schema middleware; use `c.req.valid(...)` after verification. Type inference/RPC types alone are insufficient against hostile network input.
- Check middleware order: auth/session retrieval, access control, CORS, rate limiting, body size and error handling are independent responsibilities. Do not trust a middleware merely because it is globally registered; check route mounting and bypasses.
- `c.env` and environment bindings depend on adapter/runtime. Never assume Deno/Bun/Node/Cloudflare integrations have identical startup bindings.
- Define typed `Variables`/bindings where helpful. Do **not** build DI bags or repository interfaces just to avoid Hono in tests—test real request paths directly with `app.request` and a real test DB, including negative auth/tenant/validation cases. Map unexpected errors centrally without leaking sensitive info.
- Source: https://hono.dev/docs/guides/validation
