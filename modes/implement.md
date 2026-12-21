# Implement

Deliver the smallest direct, concrete change that satisfies the task and preserves observable contracts.

1. Verify actual runtime and resolved dependency versions (`package-lock.json`/`deno.lock` and installed metadata) before changing library-dependent code (R0a in [engineering-guide.md](../engineering-guide.md)).
2. **Linear endpoints (max 1 hop) & colocation:** keep each endpoint readable top-to-bottom (validate → auth/tenant → direct Drizzle/SQL query or transaction → response) in 1–2 flat files. **Drizzle / SQL is already the repository** — do not invent `Repository` classes, `BaseRepository<T>`, `service.ts`, single-implementation `interface`s, `Row → Entity → DTO` double-mappers, `Result<T, E>` monads, factories, DI containers, branded IDs, or `types/`/`interfaces/`/`constants/`/`schemas/` subfolder trees unless a second real implementation, distinct trust boundary, or existing repo convention requires them. Project response columns directly in `.select({...})` / `.returning({...})`. Inline single-use private micro-helpers.
3. Validate untrusted inputs at boundaries (`unknown` -> schema parse), enforce actor/tenant authorization on mutations and reads, and bound async work/concurrency. Patch source and focused negative/security tests together — test endpoints directly via `app.request(...)` + a real test DB rather than mocking repositories.
4. Verify with `scripts/run-audit.sh gate --root .` (or the package's typecheck + tests + `--changed --format agent`). Report exact commands run and any uncovered scope.
