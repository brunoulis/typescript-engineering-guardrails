# Hono profile

- Hono is an HTTP framework, NOT a reason to invent 5 layers. Keep standard endpoints **linear top-to-bottom** inside the route handler (validate → auth/tenant → direct Drizzle/SQL query → response). Extract plain domain functions only when a business rule is genuinely complex or shared by a real 2nd caller (job, webhook, CLI, another route).
- Validate query, params, body and headers at ingress with `validator`/`zValidator` or existing standard-schema middleware; use `c.req.valid(...)` after verification. Type inference/RPC types alone are insufficient against hostile network input.
- Check middleware order: auth/session retrieval, access control, CORS, rate limiting, body size and error handling are independent responsibilities. Do not trust a middleware merely because it is globally registered; check route mounting and bypasses.
- `c.env` and environment bindings depend on adapter/runtime. Never assume Deno/Bun/Node/Cloudflare integrations have identical startup bindings.
- Define typed `Variables`/bindings where helpful. Do **not** build DI bags or repository interfaces just to avoid Hono in tests—test real request paths directly with `app.request` and a real test DB, including negative auth/tenant/validation cases. Map unexpected errors centrally without leaking sensitive info.
- Source: https://hono.dev/docs/guides/validation

## Handler shape in controller-based repositories

When the repository already has controllers and services, keep them, and give **every handler the same four steps in the same order**: read input → guard clauses → one service call → response. Use the simplest sibling controller as the model, not the most elaborate one.

```ts
export const createRoleHandler = factory.createHandlers(async (c) => {
  const { data, error } = await attempt(async () => {
    const { request, error: invalid } = validateCreateRole(await c.req.json().catch(() => null))
    if (!request) return c.json({ success: false, error: invalid }, 400)

    const role = await createRole(request, c.get('authClaims').sub)
    return c.json(role, 201)
  })

  if (!data) return adminAuthFailure(c, 'createRole', error)
  return data
})
```

- **One error path per handler.** Use the repository's existing wrapper (`attempt`) or, without one, let `app.onError` handle it. No separate `try/catch` for the JSON body and no `instanceof`/`error.name` ladder repeated in each handler: map known domain errors to status and message in **one** function per controller. That function logs safe fields and returns a generic message for everything else.
- **One guard, one reason.** Each `if` checks one field and returns a message naming it. Never join 5–10 conditions with `||` behind a generic "invalid request". With more than about four guards, or when two handlers share them, move them to the existing `validators/` (or schema) as one function from `unknown` to a typed request.
- **HTTP only.** Database error codes, constraint names, permission catalogs and version checks belong in the service or repository, which throws a domain error with its status and client message. The actor is validated once, in auth middleware, not in every handler.
- **Plain exports.** Export handlers directly. Use `createXxxHandlers(service)` only when the repository's instructions or existing tests need that seam; do not export both the factory and a partial default instance.
- **Check it.** The auditor reports departures as `HANDLER_ERROR_LADDER`, `HANDLER_MULTIPLE_TRY`, `HANDLER_COMPOUND_GUARD`, `HANDLER_DB_ERROR_CODE` and `HANDLER_ERROR_LEAK`; run `explain RULE` for the fix.
- **Simple does not mean unsafe.** Do not copy a sibling's defects: `c.req.json<T>()` is a cast, not validation; malformed JSON is a 400, not a 500; never return a raw `error.message` from a database or unknown error. When simplifying, keep existing auth, limits, `If-Match` checks, status codes and response shapes.
