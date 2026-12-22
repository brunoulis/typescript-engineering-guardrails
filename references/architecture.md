# Backend architecture: linear endpoints, zero pinball indirection

## Linear Endpoint Rule (Max 1 Hop)
A reader should understand an endpoint **top-to-bottom in under 30 seconds** without jumping across 5 files. Validate → check auth/tenant → run Drizzle/SQL directly → return response. **Drizzle / SQL is already the repository.**

### Bad — pinball across 6 hops for a simple update
```text
POST /orders  →  OrderController.create()
              →  OrderService.createOrder(dto)        # forwards args
              →  IOrderRepository.save(entity)        # 1 implementation
              →  DrizzleOrderRepository.save(entity)  # wraps db.insert()
              →  toOrderEntity(row)                   # copies fields
              →  toOrderResponseDto(entity)           # copies them again
```
Every hop hides the actual query, tenant check, and error path while forcing readers to bounce across files.

### Good — linear top-to-bottom in 1 file (max 1 hop)
```ts
app.patch('/:id', zValidator('json', updateSchema), async (c) => {
  const actor = c.get('actor')
  const [updated] = await db
    .update(tasks)
    .set({ title: c.req.valid('json').title })
    .where(and(eq(tasks.id, c.req.param('id')), eq(tasks.tenantId, actor.tenantId)))
    .returning({ id: tasks.id, title: tasks.title, completed: tasks.completed })
  if (!updated) return c.json({ error: 'not_found' }, 404)
  return c.json(updated)
})
```
Test it directly with `app.request('/tasks/123', ...)` against a real test database—no DI container, no repository mock, no `Row → Entity → DTO` double-mapping.

## Progressive Structure Ladder
Start at the **lowest level** that keeps behavior clear, testable, and safe. Move up a level only when concrete reuse, change pressure, or multiple real implementations require it—never by habit or LOC count.

### Level 0 (Default) — Small feature / CRUD (1 colocated file)
```text
src/
  app.ts
  modules/
    tasks.ts      # Zod schema, route handlers, direct Drizzle/SQL queries together
    users.ts
```
Keep validation, handler, query, and types side by side. Plain functions beat classes and DI bags.

### Level 1 — Medium feature with real reuse or complex tx (2–3 flat files)
```text
src/
  app.ts
  modules/
    orders/
      routes.ts   # HTTP binding, validation, auth, status codes
      queries.ts  # shared Drizzle/SQL queries or multi-table transactions (2+ callers)
      schema.ts   # runtime validator + inferred types (optional if small)
```
Extract into `queries.ts` **only** when the same query/transaction has **2+ callers** (e.g., HTTP route + background job) or holds genuinely complex multi-table transaction logic.

### Level 2 — Large feature / genuine polymorphic boundary
Add a port `interface` or separate adapter file **only** when at least one of these holds:
- There are **2+ real runtime implementations** (e.g., Stripe + local fake for an external network API, or SQLite + PostgreSQL).
- There is a **distinct trust or lifecycle boundary** (e.g., worker/IPC protocol, independently deployed consumer contract).
- Direct tests cannot stay reliable without a real seam at the boundary.

Existing repo conventions prevail during local edits; do not reorganize working code just to match a ladder.

## Core design rules
1. **No Repository wrappers over Drizzle/SQL:** call `db.select/insert/update/delete/transaction` directly.
2. **Project columns directly:** use `.select({ id: tasks.id, ... })` / `.returning({ ... })` instead of `Row → Entity → DTO` double-mapping. Never leak DB internals or secrets.
3. **No single-use helper fragmentation:** don't scatter 3–8 line private helpers across files when inline code reads linearly.
4. **No `Result<T, E>` monads or error-class-per-status hierarchies** for simple routes—return the status response directly or throw a simple error mapped centrally. This bans introducing one; keep using a small `attempt()` helper the repository already has.
5. Shared code requires **2+ real consumers** and stable shared semantics—not similar spelling. Avoid `utils`, `helpers`, and mega `types` dumping grounds.

## Abstraction Budget Gate
Before creating a new file, `interface`, `class`, wrapper, factory, or helper function, answer:
1. Is there a **second real caller or implementation** right now?
2. Does it remove real coupling or hide a dangerous boundary (external HTTP, crypto, worker IPC)?
3. Could inline code in the same endpoint read cleanly top-to-bottom?
4. How many extra file jumps does a reader now have to trace?

If the answer favors keeping it linear and local, **do not extract**. Re-evaluate only when real pain appears.
