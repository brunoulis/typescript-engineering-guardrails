---
name: typescript-engineering-guardrails
license: MIT
description: >-
  Use when implementing, auditing, reviewing, refactoring or migrating TypeScript
  backends on Node.js, Bun or Deno, including Hono, Better Auth, Drizzle,
  PostgreSQL and identified TimescaleDB usage.
metadata:
  version: "2.5.0"
  family: "engineering-guardrails"
  tags:
    - typescript
    - node
    - bun
    - deno
    - hono
    - better-auth
    - drizzle
    - backend
    - security
    - architecture
    - anti-slop
---

# TypeScript engineering guardrails

**Simplicity first — linear endpoints, max 1 hop:** write direct, flat, concrete TypeScript with the fewest justified moving parts. Keep each endpoint readable top-to-bottom (validate → auth/tenant → direct Drizzle/SQL query or transaction → response) in **at most 1 hop**. **Drizzle / SQL is already the repository** — never wrap it in `Repository` classes, `BaseRepository<T>`, service layers, `Row → Entity → DTO` double-mappers, `Result<T, E>` monads, single-implementation `interface`s, factories, DI containers, branded IDs, or single-use micro-helpers that force jumping around to trace one request. Colocate small features in 1–2 flat files; never invent `types/`/`interfaces/`/`constants/`/`schemas/` subfolder trees unless a second real implementation, distinct trust boundary, or existing repo convention requires them. **Repos that already have controllers/services:** keep them and give every handler one shape (read input → one-reason guards → one service call → response, with a single error path through the existing `attempt`/`onError`); see [references/hono.md](references/hono.md#handler-shape-in-controller-based-repositories). Test endpoints directly with `app.request(...)` and a real test DB instead of inventing DI/repository seams just to avoid Hono in tests. Verify resolved dependency versions (R0a) before editing library-dependent code. For small edits, start with one scoped read (`rg` on the affected files, manifest, tests, and runner; or `node <skill-dir>/scripts/package-context.cjs --brief FILE`).

Patch source and focused tests together. Validate untrusted input at boundaries, enforce actor/tenant authorization, and bound async work. If failure may drain in-flight work, attach the rejection assertion before triggering failure. Settle all controlled peers independently of the aggregate, even for late rejections; await the assertion after settling peers and check the original reason (including falsy values). For iterator cleanup, fail a read and assert which acquired iterators close, in order, including the one that failed.

Verify in one pass using the project runner or bundled auditor via `scripts/run-audit.sh` (or `scripts/run-audit.ps1`; auto-falls back to `deno` or force `TS_RAILS_RUNTIME=deno`). For fast iteration use `--format agent` with `--changed` (or `--changed-base REF`), `--format pr` for compact GitHub PR comments, `trace --root .` to map endpoints/hops/validation/auth/DB (with `deno.json` `importMap`), `deps --root .` for R0a lockfile/installed drift checks (including `deno.lock`), `deno-perms --root .` to cross-check Deno task permissions vs source capabilities, `db-check --root .` for offline SQL migration DDL and Drizzle sensitive-column/tenant-scoping checks, `env-check --root .` for `.env.example` drift and secret hygiene (never reads `.env`), or `watch --root .` for delta polling. Done means `gate --root .` (runs `deno fmt --check`, `deno lint`, `deno check`, `deno test` on Deno repos) passes; never delete `.ts-guardrails/gate-baseline.json`, drop asserts, or weaken tests to pass. Read and record project rules via `rules --root .` (`ts/RULES.md`). Use `explain [RULE]`, `doctor --root .` (`doctor oracle` for Oracle preflight), and `init --root .` for playbooks, environment checks, and `.ts-rails.json` setup. MCP hosts can run the zero-dep native server `scripts/ts-rails-mcp.cjs` on Node ([templates/mcp-config.json](templates/mcp-config.json)) or directly on Deno ([templates/mcp-config-deno.json](templates/mcp-config-deno.json)).

**Token budget:** never print `--format json`, `sarif`, or `guardrails` to stdout to read them yourself—use `--format agent` (with `--changed` / `--changed-base REF`), `watch`, or `gate`, and pass `--output FILE` for CI artifacts (`--format pr` for PR comments).

**Orchestration & host tools:** stay single-agent for focused 1–2 file edits. When `ts-rails-mcp` (or CLI) is available, fan out read-only `deps`, `trace`, `db-check`, `env-check`, and `--root . --format agent` (add `--changed` only for existing diffs) in parallel before editing. For multi-module audits, parallel worktree writers (`--write-scope`, `--no-update-baseline`, isolated test DBs), clean-context adversarial review (auth/tenant, Drizzle migrations, runtime migrations, deep refactors), or compaction recovery, load [agent-workflow](references/agent-workflow.md).

Mode (load only the active one): [audit](modes/audit.md), [implement](modes/implement.md), [refactor](modes/refactor.md), [deep-refactor](modes/deep-refactor.md). Open [engineering-guide.md](engineering-guide.md) only for wider audits, R0a migrations, or cross-cutting architecture; load individual `references/*.md` files only when relevant. Keep audits read-only. Patch-only clients can use `scripts/package-context.cjs --task FILE`. Report exact commands run and any uncovered scope.
