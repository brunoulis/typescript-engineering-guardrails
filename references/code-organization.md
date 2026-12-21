# Code organization: colocation first, optional folder separation

## Default: colocate flat per feature

Keep code that changes together in the **same file** (1 file for small CRUD/endpoints, 2–3 flat files as complexity grows). Do **not** split tiny 2–15 line schemas, types, constants, or interfaces into four subdirectories by default:

```text
src/
  modules/
    notifications.ts   # default for small features: schema, types, constants, handler together
    orders/
      routes.ts        # 2-3 flat files when the feature genuinely grows
      queries.ts
      schema.ts
```

When a feature stays small, colocation reduces jump overhead, eliminates micro-file clutter, avoids unnecessary barrel exports, and makes HTTP → SQL immediately traceable.

## When separate folders ARE justified

Use dedicated `types/`, `interfaces/`, `constants/`, and `schemas/` folders **only** when:
1. The **existing repository already follows** that convention (preserve local consistency during edits and bugfixes), **or**
2. The **user explicitly requests** separated folders, **or**
3. A large module has enough distinct declarations that flat files genuinely hurt navigation.

In those repositories:
- Put runtime validators (Zod/Valibot/Standard Schema) in `schemas/` and derive types via `z.infer<typeof schema>` or Drizzle `$inferSelect`/`$inferInsert`—never duplicate fields manually.
- Put type aliases, unions, and domain variants in `types/` (use `import type` / `export type`).
- Put **real** object contracts/outbound ports in `interfaces/`—never force `interface IFoo` for a single concrete class.
- Put `as const` runtime values, limits, and event names in `constants/`—never secrets, mutable caches, or live clients.
- Promote definitions to `shared/*` only with a **real second consumer** and stable shared meaning.
- Never create empty scaffolding folders or placeholder files.

## Dependency direction and imports
- Avoid feature A importing internals from feature B; expose a deliberate contract, not a barrel exporting everything.
- Avoid circular imports and barrels that trigger side effects. Use `import type` where possible and verify `verbatimModuleSyntax`/ESM behavior under the actual Node/Bun/Deno setup.
- Never force all interfaces into a disconnected global `src/interfaces` folder.

## Review checklist for agents
1. Would 1–2 flat colocated files be clearer than splitting into subfolders?
2. Am I duplicating a contract that already has an authoritative schema or ORM type?
3. Does this `interface` have 2+ real implementations or a genuine boundary (otherwise inline/remove)?
4. Did I create any tiny 2–15 line file or empty folder purely for symmetry?
5. Did this change introduce a cycle or expose DB/auth internals?
6. If the repo already uses `types/`/`interfaces/`/`constants/`/`schemas/`, am I following it without inventing extra abstractions?

## Refactors of existing folders
- First map usage/imports and public contracts; avoid wholesale folder rearrangements during unrelated work.
- Move definitions in small mechanical commits, keep stable re-exports temporarily if consumers depend on paths, run `tsc` and tests, and inspect actual runtime import behavior.
