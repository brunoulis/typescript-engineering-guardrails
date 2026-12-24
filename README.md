<div align="center">

<img src="assets/logo.gif" alt="TypeScript Engineering Guardrails logo: a pixel-art miner in a mine cart with the TypeScript logo" width="480">

# TypeScript Engineering Guardrails

*Rails to prevent mistakes, not rails to impose abstractions.*

[![CI](https://github.com/brunoulis/typescript-engineering-guardrails/actions/workflows/skill-ci.yml/badge.svg)](https://github.com/brunoulis/typescript-engineering-guardrails/actions/workflows/skill-ci.yml)
![Skill v2.5.0](https://img.shields.io/badge/skill-v2.5.0-3178C6?style=flat-square)
![Auditor v2.5.0](https://img.shields.io/badge/auditor-v2.5.0-235A97?style=flat-square)
![Node >=22.13](https://img.shields.io/badge/Node-%3E%3D22.13-339933?style=flat-square)
[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)

[Quick Start](#quick-start) · [Modes & Philosophy](#modes-profiles--philosophy) · [Runtime Workflows](#runtime-workflows-node-bun-deno) · [Gate](#done-means-gate-passes) · [Audit Tool](#structural-audit-tool-ts-rails-audit) · [Trace, Deps & MCP](#endpoint-tracer-r0a-deps--native-mcp-server) · [CI & Contracts](#ci-baselines--shared-contract) · [Memory Safety](#memory-safe-execution) · [Examples](#executable-examples) · [Repository Map](#repository-map)

</div>

---

Portable AI agent skill for **implementing, auditing, and refactoring TypeScript backends** on **Node.js, Bun, and Deno** (including Hono, Better Auth, Drizzle, PostgreSQL, TimescaleDB, and Oracle), paired with **`ts-rails-audit`**, a read-only static auditor with executable `gate`, `rules`, `explain`, `doctor`, `init`, and `watch` commands.

- **Linear endpoints, max 1 hop** — keep request handling readable top-to-bottom (`validate → auth/tenant → direct Drizzle/SQL query → response`) in 1–2 flat files, verified automatically by `trace`. **Drizzle / SQL is already the repository** — no default `Repository` classes, `service.ts` forwarding chains, `Row → Entity → DTO` double-mappers, or 4-subfolder micro-scaffolding.
- **Anti-over-abstraction checks** — `--score` flags forwarding wrapper classes (`DELEGATING_LAYER`), single-implementation interfaces (`SINGLE_IMPL_INTERFACE`), and exact pass-through functions (`PASSTHROUGH_FUNCTION`).
- **Readable handler checks** — flags Hono handlers with copied error ladders, several `try` blocks, long `||` guards, database codes in controllers, and internal error messages returned to clients (`HANDLER_*`).
- **First-class Deno 2.x suite** — Deno-native `gate` (`fmt`, `lint`, `check --frozen`, `test`), permission/task cross-checker (`deno-perms`), `importMap` alias resolution in `trace`, real `deno.lock` resolution in `deps`, 5 Deno AST rules (`DENO_UNPINNED_SPECIFIER`, `DENO_COMMAND_SHELL`, `DENO_SERVE_NO_ERROR_OR_SIGNAL`, `DENO_UNVALIDATED_ENV_ASSERTION`, `DENO_TEST_SANITIZER_DISABLED`), and zero-Node execution (`TS_RAILS_RUNTIME=deno`).
- **Native MCP server & R0a inspector** — zero-dependency stdio MCP server (`scripts/ts-rails-mcp.cjs`) exposing all 10 tools directly to Claude Code, Cursor, Codex, and Antigravity (on Node or Deno) without shell wrappers, plus `deps` for instant manifest vs lockfile vs installed drift checks, `db-check` for offline SQL migration and Drizzle safety, and `env-check` for `.env.example` drift and secret hygiene.
- **Evidence before opinion** — grounded in resolved dependency versions (R0a), official declarations, and real HTTP/SQL integration suites; findings distinguish `CONFIRMED` defects from P2/P3 `HEURISTIC` leads.
- **Token-efficient routing** — [`SKILL.md`](SKILL.md) stays compact, loads only the active mode (`modes/`) and relevant references, and uses `--format agent` / `--changed` / `watch` to keep output small.
- **Strictly non-destructive defaults** — read-only audits never edit target sources, execute target scripts, or replace compilers; `scripts/run-audit.sh` (and `.ps1`) cap Node heap memory and stay in syntax mode under tight RAM.

```mermaid
flowchart LR
    Prompt["Task or Prompt"] --> Skill["SKILL.md (linear, max 1 hop)"]
    Skill --> Mode["Mode (audit / implement / refactor / deep-refactor)"]
    Mode --> Profile["Profile (api / auth / database / worker / library / migration)"]
    Profile --> Refs["On-demand references/"]
    Refs --> Tool["ts-rails-audit (agent / pr / guardrails / gate / watch)"]
```

## Quick Start

### One-command universal install

No build clone is required. The installer stores one canonical copy in `.agents/skills/typescript-engineering-guardrails` and creates symlinks (POSIX) or NTFS junctions (Windows) for every detected AI harness.

**macOS / Linux / WSL:**

```sh
curl -fsSL https://raw.githubusercontent.com/brunoulis/typescript-engineering-guardrails/main/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/brunoulis/typescript-engineering-guardrails/main/install.ps1 | iex
```

Auto-detects Claude Code, Codex, Antigravity (universal `~/.agents/skills`), Cursor, Gemini CLI, OpenCode, Windsurf, GitHub Copilot, Hermes Agent, Roo Code, and Cline. Add `--project .` (or `$env:TS_RAILS_SCOPE="project"`) for a project-local install, `--agent <list>` to select harnesses, `--with-tool` to run `npm ci --ignore-scripts && npm run build` inside the installed skill copy when free RAM >= 768 MB, `--dry-run` to preview, and `--uninstall` to remove only managed files. See [INSTALL.md](INSTALL.md) for all flags, `npx skills`, manual setup, updates, and uninstall details.

### First audit run

```sh
# Recommended RAM-safe wrapper, compact agent output
<skill>/scripts/run-audit.sh --root . --format agent

# Incremental scan of files changed against HEAD
<skill>/scripts/run-audit.sh --root . --changed --format agent

# Executable done-check
<skill>/scripts/run-audit.sh gate --root .
```

<details>
<summary><strong>Requirements, offline tool prep &amp; ripgrep installation</strong></summary>

| For | Requirement |
| --- | --- |
| Skill instructions & references | Any supported harness (Claude Code, Codex/Antigravity, Cursor, Gemini CLI, OpenCode, Windsurf, GitHub Copilot, Hermes Agent, Roo Code, Cline). |
| Project checks | Target project's own runtime (`node`, `bun`, or `deno`) and lockfile. |
| Bundled audit tool (`tool/`) | **Node >=22.13.0** (local full checks recorded on **24.22.1**) plus locked TypeScript **6.0.3**. This does **not** impose a Node version on the audited project. |
| Scoped context read (`SKILL.md`) | [ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`) recommended; falls back to `node <skill>/scripts/package-context.cjs --brief FILE`. |
| Real DB examples (`verify:data`) | Docker, Bun **1.3.10**, and Deno **2.9.8** (independent of installing the skill). |

**Prepare the auditor ahead of time (run inside the skill folder, never inside the audited app):**

```sh
npm ci --ignore-scripts
npm run build
npm run check
npm test
```

**Install ripgrep:**

| Platform | Command |
| --- | --- |
| Windows | `winget install --id BurntSushi.ripgrep.MSVC --exact` (or `choco install ripgrep` / `scoop install ripgrep`) |
| macOS | `brew install ripgrep` |
| Debian / Ubuntu | `sudo apt install ripgrep` |
| Fedora | `sudo dnf install ripgrep` |
| Arch | `sudo pacman -S ripgrep` |

Confirm with `rg --version` (see the [ripgrep installation guide](https://github.com/BurntSushi/ripgrep#installation)).

Official skill discovery docs: [Claude Code](https://code.claude.com/docs/en/skills) · [Codex](https://learn.chatgpt.com/docs/build-skills) · [Hermes Agent](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills/).

</details>

## Modes, Profiles & Philosophy

### Linear endpoints & Progressive Structure Ladder

Every endpoint should be readable **top-to-bottom in under 30 seconds** with **at most 1 hop** ([references/architecture.md](references/architecture.md)):

1. **Level 0 (Default):** 1 flat colocated file per small feature (`tasks.ts` — schema, route, direct Drizzle/SQL query, and inferred types together). Test directly with `app.request(...)` + a real test DB.
2. **Level 1:** 2–3 flat files (`routes.ts`, `queries.ts`, `schema.ts`) only when a query/transaction has **2+ callers** or genuinely complex multi-table orchestration.
3. **Level 2:** Add a port `interface` only when **2+ real runtime implementations** or a distinct trust/lifecycle boundary exist. Separate `types/`/`interfaces/`/`constants/`/`schemas/` folders are used **only** when the existing repository enforces them or the user explicitly asks for them.

### Task modes

| Mode | Goal | Edits code? | Example agent prompt |
| --- | --- | --- | --- |
| [`audit`](modes/audit.md) | Read-only triage, evidence-backed findings, and dispositions | **No** | *"Use `typescript-engineering-guardrails` in **audit** mode with api, auth and database profiles. Keep it read-only and report confidence and skipped scope."* |
| [`implement`](modes/implement.md) | Smallest linear change (max 1 hop) with negative/security tests | Yes | *"**implement** mode: add `PATCH /tasks/:id` directly with Zod + Drizzle tenant scoping and `app.request` tests. No repository wrapper."* |
| [`refactor`](modes/refactor.md) | Behavior-preserving cleanup that collapses unnecessary hops | Yes | *"**refactor** mode: flatten this `route → service → repository → mapper` chain into linear code; preserve HTTP contracts and tests."* |
| [`deep-refactor`](modes/deep-refactor.md) | Options (including "keep local") and staged migration plan | Plan-only unless authorized | *"**deep-refactor** mode: compare keeping modules flat vs splitting a shared package. Show effort, risks, and rollback first."* |

### Profiles & stack emphasis

| Profile | Primary focus | Key references |
| --- | --- | --- |
| `api` | Validation at ingress, status/error mapping, linear Hono handlers | [hono](references/hono.md), [types-and-contracts](references/types-and-contracts.md) |
| `auth` | Sessions, CSRF/origin checks, object/tenant authz (authn != authz) | [better-auth](references/better-auth.md), [security](references/security.md) |
| `database` | Constraints, same-client transactions, RLS, pools, migrations | [drizzle](references/drizzle.md), [postgresql](references/postgresql.md), [timescaledb](references/timescaledb.md), [oracle](references/oracle.md) |
| `worker` | Cancellation, `AbortSignal`, bounded concurrency, shutdown, backpressure | [async-performance](references/async-performance.md), [native-interoperability](references/native-interoperability.md) |
| `library` | Strict public types, payload/consumer compatibility, minimal deps | [types-and-contracts](references/types-and-contracts.md), [testing-and-ci](references/testing-and-ci.md) |
| `migration` | R0a version gap analysis, runtime parity, staged rollback | [refactoring](references/refactoring.md), [runtime-node](references/runtime-node.md), [runtime-bun](references/runtime-bun.md), [runtime-deno](references/runtime-deno.md) |

### Non-negotiable rails (R0–R12)

See [engineering-guide.md](engineering-guide.md) for the complete contract.

| Group | Rails | Summary |
| --- | --- | --- |
| Grounding & contracts | R0, R0a, R1 | Verify resolved dependency versions against matching official docs/declarations before changing library-dependent code; preserve observable HTTP, error, auth, DB, and event contracts. |
| Simplicity & layout | R2, R2a, R5 | Linear endpoints (max 1 hop); Drizzle/SQL is already the repository; colocate by default in 1–2 flat files; test normal endpoints directly with `app.request(...)` instead of inventing DI/repository seams. |
| Boundaries & security | R3, R4, R7 | Validate `unknown` input at ingress (never `JSON.parse(...) as T`); enforce owner/tenant authorization on every read/write; keep transactions on one client and test negative cross-tenant paths against a real DB. |
| Async & perf | R6, R9 | Bound concurrency, timeouts, cancellation, and retries; measure end-to-end p50/p95/p99, heap/RSS, and event-loop lag before optimizing or adding native code. |
| Proof & review | R8, R10, R11, R12 | Test real failure/authz/rollback paths; keep diffs small and reversible; explain exceptions honestly; separate implementation from skeptical review. |

## Runtime Workflows (Node, Bun, Deno)

Use the affected package's own runtime, lockfile, and scripts:

**Node.js:**

```sh
npx tsc --noEmit
npm test
<skill>/scripts/run-audit.sh --root . --changed --format agent
```

**Bun:**

```sh
bun test
bunx tsc --noEmit
<skill>/scripts/run-audit.sh --root . --format agent
```

**Deno:**

```sh
deno check .
deno lint
deno test
<skill>/scripts/run-audit.sh --root . --integration deno-check --integration deno-lint --integration deno-graph --integration deno-audit
```

> [!NOTE]
> The TypeScript Program adapter (`--mode typed`) does **not** resolve Deno import maps, JSR, or Deno runtime libraries and reports `DENO_SEMANTICS_UNSUPPORTED`. Always use the native Deno integrations (or `deno check`/`lint`/`test`) for Deno projects; see [references/runtime-deno.md](references/runtime-deno.md).

## Done means `gate` passes

```sh
<skill>/scripts/run-audit.sh gate --root .
<skill>/scripts/run-audit.sh gate --root . --repeat 3 --skip typecheck
<skill>/scripts/run-audit.sh gate --root . --format pr
```

`gate` turns the guide's prose rules into repeatable executable checks. Skipped checks are reported as `SKIP`, never as `PASS`.

| Check | Fails when |
| --- | --- |
| `fmt`, `lint` (Deno) | On `deno.json(c)` projects: `deno fmt --check` or `deno lint` fails (skippable via `--skip fmt,lint`) |
| `typecheck` | `npm run check`, local `tsc --noEmit`, `deno task check`, or `deno check --frozen` fails (skipped cleanly when none exist) |
| `test` | `npm test`, `deno task test`, or `deno test` fails; `--repeat N` flags non-deterministic runs as `failed k of N runs (intermittent)` |
| `source` | Any production `.ts`/`.tsx`/`.mts`/`.cts` file fails to parse |
| `unfinished` | Production code calls `todo()`/`notImplemented()` or throws `new Error("TODO/not implemented/unimplemented...")` |
| `audit` | Audit is `INCOMPLETE` or finds leads at `>= --fail-on` (default `P2`) |
| `test-count` | Syntactic test or assertion count drops below `.ts-guardrails/gate-baseline.json` (enforcing the stricter of working copy and `HEAD`) |
| `write-scope` | Only with `--write-scope GLOB`: a file changed against `--base` (default `HEAD`, including untracked files) falls outside the globs (`.ts-guardrails/` and `ts/RULES.md` are exempt) |

<details>
<summary><strong>Gate baseline mechanics, <code>.ts-rails.json</code> config &amp; syntactic counting caveats</strong></summary>

- `--gate-baseline FILE` overrides the default `.ts-guardrails/gate-baseline.json`. The baseline is created on the first passing gate and raised on later passes unless `--no-update-baseline` is passed (for parallel worktree workers or read-only CI); failing gates never lower it.
- The committed `HEAD` version is enforced as well: deleting or editing the working copy cannot bypass a committed baseline.
- `test-count` counts syntactic `test(...)`, `it(...)`, `Deno.test(...)`, `assert(...)`, `assert.*(...)`, and `expect(...)` calls in test files; dynamically generated tests are not counted.
- Generate a validated `.ts-rails.json` config with `init --root . --dry-run` (remove `--dry-run` to write).

</details>

### Project rules & stall detection

```sh
<skill>/scripts/run-audit.sh rules --root .
<skill>/scripts/run-audit.sh rules --root . --add "Keep Hono CRUD endpoints linear with direct Drizzle queries."
```

Rules are `- ` bullets in `ts/RULES.md` (prose and headings are preserved, duplicates are skipped). Whenever rules exist, `gate` and `--format agent` emit a one-line `rules:` reminder.

`gate` also detects circular fixes: it logs distinct production source fingerprints and failing-item counts in `.ts-guardrails/gate-history.jsonl` (with an adjacent `.gitignore`). After 3 consecutive source changes fail to beat the best earlier count, it emits `stalled:` so the agent stops and asks the user. A passing gate removes the history file.

## Structural Audit Tool (`ts-rails-audit`)

Prepare inside the skill folder (never inside the audited app):

```sh
npm ci --ignore-scripts
npm run build
```

### Layered analyzers

| Layer | Default | Executes target code? | Capabilities |
| --- | --- | --- | --- |
| Syntax AST scan | on | no | Parser-based rules across `.ts`/`.tsx`/`.mts`/`.cts`, import-aware framework leads, SQL interpolation leads, root `deno.json(c)` task permission checks |
| Typed semantic mode | `--mode typed --project tsconfig.json` | no | Compiler-resolved `JSON.parse`/`Body.json`/Undici `BodyMixin.json`, `Promise.all` tuple bounds, `await array.forEach(async ...)`, resolved import/reexport graph, configured layer boundaries |
| Quality dimensions | `--score` | no | Separate 0–3 grades (or `null`, never summed): `duplication`, `complexity`, `coupling`, `useless-layers` (`DELEGATING_LAYER`, `SINGLE_IMPL_INTERFACE`, `PASSTHROUGH_FUNCTION`), and `tests` (import reachability only, not coverage) |
| Snapshot integrations | `--integration knip` / `dependency-cruiser` | no | Pinned Knip **6.45.1** (plugins disabled) and dependency-cruiser **18.7.2** on sanitized temporary source snapshots |
| Deno integrations | `--integration deno-check\|lint\|graph\|audit` | no | Runs the project's own Deno tools on an isolated temporary snapshot (`deno.json(c)` + `importMap` + `deno.lock` as data) |
| Oracle preflight | `doctor oracle` | no | Inspects Oracle Instant Client presence/version and driver mode evidence without opening a DB connection |

> [!WARNING]
> **Security and side effects:** `ts-rails-audit` never edits audited sources, installs target dependencies, executes target scripts/configs, or connects to databases. `gate` runs the target project's own `typecheck` and `test` commands (unless `--skip` is passed) and writes only `.ts-guardrails/`. `rules --add` writes only `ts/RULES.md`. Run `gate` only on trusted projects.

### Output formats & exit codes

| Format | Flag | Purpose |
| --- | --- | --- |
| Text | `--format text` | Human-readable terminal summary |
| Agent | `--format agent` | Compact grouped leads (`P2  RULE file:lines -> minimal fix`); hides `P3` unless `--verbose`; respects `--limit` (default `10`) |
| PR | `--format pr` | Compact GitHub PR Markdown table for both audit and `gate` |
| JSON | `--format json` | Native `schemaVersion: 1` report (pass `--output FILE`) |
| SARIF | `--format sarif` | SARIF 2.1.0 for GitHub Code Scanning (pass `--output FILE`) |
| Guardrails family | `--format guardrails` | Shared family v1 schema ([contracts/README.md](contracts/README.md), pass `--output FILE`) |

**Token budget:** never print `--format json`, `sarif`, or `guardrails` to stdout to read them yourself—use `--format agent` (with `--changed` / `--changed-base REF`), `watch`, or `gate`, and pass `--output FILE` for CI artifacts.

**Exit codes (audit):** `0` complete selected analysis · `1` usage/config/compiler/incomplete failure · `2` explicit `--fail-on-signals` or valid `--fail-on-new` policy triggered.

### Rules checked

| Rule | Priority | Flags | Deliberately ignores |
| --- | --- | --- | --- |
| `EXPLICIT_ANY` | P2 | Explicit `any` type keyword | `unknown`, strings, comments |
| `NON_NULL_ASSERTION` | P3 | Postfix `!` assertion | Logical negation (`!x`) |
| `EMPTY_CATCH` | P2 | Empty `catch` block (including comment-only) | Catches with handling/rethrow |
| `RETURN_IN_FINALLY` | P2 | `return` inside `finally` of current function | Returns in nested functions inside `finally` |
| `UNVALIDATED_JSON_CAST` | P2 | Direct `JSON.parse(...) as T` / `response.json() as T` / `c.req.json<T>()` | `as const`, validated calls, shadowed globals (typed mode) |
| `AUTH_SECURITY_DISABLED` | P2 | Literal `disableCSRFCheck: true` / `disableOriginCheck: true` | `false`, non-literal values |
| `POTENTIALLY_UNBOUNDED_CONCURRENCY` | P2 | `Promise.all(items.map(...))` | Fixed arrays, statically bounded small tuples (typed mode) |
| `AWAIT_ASYNC_FOREACH` | P2 | `await array.forEach(async ...)` (typed mode) | Synchronous callbacks, `for..of` loops |
| `TS_SUPPRESSION` | P2 | Directive-shaped `@ts-ignore` / `@ts-nocheck` | `@ts-expect-error`, strings, regexes, JSX text, prose |
| `BROAD_DENO_PERMISSIONS` | P2 | Root `deno.json(c)` task `-A` / `--allow-all` before script | Scoped flags (`--allow-net=...`), flags after `--` |
| `DELEGATING_LAYER` | P3 (`--score`) | Class with >=2 forwarding methods and no transforms | Classes with `extends`/`implements`, transformed args |
| `SINGLE_IMPL_INTERFACE` | P3 (`--score`) | Non-ambient interface with exactly 1 implementing class | Data interfaces (0 impls), polymorphic ports (2+), extended, ambient, merged |
| `PASSTHROUGH_FUNCTION` | P3 (`--score`) | Named function/arrow forwarding exact positional args | Transformed/extra args, extra logic, 0-arg thunks, recursive calls |
| `DUPLICATE_BODY`, `HIGH_COMPLEXITY`, `DEPENDENCY_CYCLE`, `FORBIDDEN_DEPENDENCY` | P3 (`--score`) | Clones, cyclomatic complexity, runtime import cycles, configured boundaries | Type-only edges for cycles; nested functions for complexity |
| `BETTER_AUTH_SECURITY_DISABLED`, `DRIZZLE_MUTATION_WITHOUT_WHERE`, `DRIZZLE_RAW_REQUEST_SET`, `PG_POOL_TRANSACTION` | P2 | Import-aware framework/DB leads | Unrelated shadowed names; see [framework-signals](references/framework-signals.md) |
| `SQL_STRING_INTERPOLATION`, `SQL_DYNAMIC_IDENTIFIER` | P2 | Non-constant interpolation in SQL `query`/`execute` calls | Numbered placeholders, string/number literals, same-file `const` |
| `HANDLER_ERROR_LADDER` | P2 | Error-to-status ladder repeated in 2+ handlers of a file | One ladder, or one shared failure function |
| `HANDLER_MULTIPLE_TRY` | P2 | 2+ `try` blocks in one handler | One `try` per handler |
| `HANDLER_COMPOUND_GUARD` | P2 | 5+ checks on 2+ fields joined with `\|\|` returning one response | Up to 4 checks; any number on one field; conditions that do not respond |
| `HANDLER_DB_ERROR_CODE` | P2 | SQLSTATE or `errorNum` compared in a controller that imports a service/repository | Colocated modules that run their own queries |
| `HANDLER_ERROR_LEAK` | P2 | `error.message` reaching a 5xx response | 4xx domain messages; messages that are only logged |
| `DENO_UNPINNED_SPECIFIER`, `DENO_COMMAND_SHELL`, `DENO_UNVALIDATED_ENV_ASSERTION`, `DENO_TEST_SANITIZER_DISABLED`, `DENO_SERVE_NO_ERROR_OR_SIGNAL` | P2 / P3 | Unpinned `npm:`/`jsr:` imports, shell `Deno.Command` with dynamic args, unvalidated `Deno.env.get` / secret fallbacks, disabled `Deno.test` sanitizers, `Deno.serve` without `signal` | Pinned specifiers, direct binary args, checked env vars, non-secret defaults |
| `KNIP_*`, `EXTERNAL_DEPENDENCY_CYCLE`, `DENO_*` | P2/P3 | Opt-in snapshot integration leads | Never fed into `--score`; see [scanner](references/scanner.md) |

> [!NOTE]
> All static findings are **P2/P3 `HEURISTIC` leads**, never confirmed vulnerabilities or automatic `P0`/`P1`. Run `explain <RULE>` for the full playbook (*why*, *keep when*, *minimal*, *structural*, *verify*).

### Additional commands

```sh
<skill>/scripts/run-audit.sh explain                          # list all 36 rules
<skill>/scripts/run-audit.sh deno-perms --root . --format agent # Deno task perms vs source capabilities
<skill>/scripts/run-audit.sh db-check --root . --format agent   # SQL migration DDL + Drizzle safety
<skill>/scripts/run-audit.sh env-check --root . --format agent  # .env.example drift + secret hygiene
<skill>/scripts/run-audit.sh explain PASSTHROUGH_FUNCTION     # playbook for one rule
<skill>/scripts/run-audit.sh doctor --root .                  # Node, TS, tools, config, baseline, rules
<skill>/scripts/run-audit.sh doctor oracle --root .           # Oracle Instant Client preflight
<skill>/scripts/run-audit.sh init --root . --dry-run          # generate validated .ts-rails.json
<skill>/scripts/run-audit.sh watch --root . --interval-ms 1000
node <skill>/scripts/package-context.cjs --task TASK.md       # compact patch context snapshot
```

## Endpoint Tracer, R0a Deps & Native MCP Server

### Endpoint & hop tracer (`trace`)

Maps Hono, Express, and Fastify routes across validation, auth/tenant signals, call-graph hops, touched files, and DB operations—flagging `PINBALL_INDIRECTION` (`> --max-hops`, default `2`, or `>= 4` files), `UNVALIDATED_WRITE`, `NO_AUTH_SIGNAL`, and `MUTATION_NO_SCOPE`.

```sh
<skill>/scripts/run-audit.sh trace --root . --format agent
<skill>/scripts/run-audit.sh trace --root . --max-hops 1 --format pr
```

### R0a version & lockfile inspector (`deps`)

Read-only comparison of `package.json` (`engines`, `packageManager`, `overrides`, declared ranges), `package-lock.json` (plus detection of `bun.lock`/`pnpm-lock.yaml`/`yarn.lock` and nested duplicate versions), installed `node_modules/<pkg>/package.json`, and `deno.json(c)` / `deno.lock`. Never executes target code.

```sh
<skill>/scripts/run-audit.sh deps --root . --format agent
<skill>/scripts/run-audit.sh deps --root . --all --format pr
```

### Native stdio MCP server (`ts-rails-mcp`)

Zero-dependency JSON-RPC 2.0 MCP server (`scripts/ts-rails-mcp.cjs`, generated by `npm run build` from `tool/src/mcp-entry.cts`). Runs on Node ([templates/mcp-config.json](templates/mcp-config.json)) or directly on Deno with no Node required ([templates/mcp-config-deno.json](templates/mcp-config-deno.json)):

```json
{
  "mcpServers": {
    "typescript-engineering-guardrails": {
      "command": "node",
      "args": ["/ABS/PATH/TO/typescript-engineering-guardrails/scripts/ts-rails-mcp.cjs"]
    }
  }
}
```

| MCP tool | Read-only | Purpose |
| --- | --- | --- |
| `ts_rails_audit` | yes | Static audit (`syntax` / `typed`, `--changed`, `--score`, `agent`/`text`/`pr`/`json`/`guardrails`) |
| `ts_rails_trace` | yes | Endpoint route → validation → auth → hops → DB tracer (supports `deno.json` `importMap`) |
| `ts_rails_deps` | yes | R0a manifest vs lockfile (`package-lock.json` & `deno.lock`) vs installed version & duplicate inspector |
| `ts_rails_deno_perms` | yes | Cross-check Deno source capabilities vs `deno.json(c)` task flags + least-privilege suggestions |
| `ts_rails_db_check` | yes | Offline SQL migration DDL safety and Drizzle/SQL sensitive-column or multi-tenant query scoping |
| `ts_rails_env_check` | yes | Read-only `.env.example` drift, unsafe secret fallbacks, and hardcoded secret literals (never reads `.env`) |
| `ts_rails_gate` | no | Executable done-check (`fmt`, `lint`, `typecheck`, `test`, `source`, `unfinished`, `audit`, `test-count`) |
| `ts_rails_rules` | no | Read or append persistent rules in `ts/RULES.md` |
| `ts_rails_explain` | yes | List all 36 rules or inspect one rule playbook |
| `ts_rails_doctor` | yes | General environment/project doctor or Oracle Instant Client preflight (`oracle: true`) |

## CI, Baselines & Shared Contract

```sh
# 1. Record debt baseline once (outside audited source tree)
node scripts/ts-rails-audit.cjs --root . --write-baseline /reports/rails-baseline.json

# 2. Fail only on new leads and emit SARIF for Code Scanning
node scripts/ts-rails-audit.cjs --root . --baseline /reports/rails-baseline.json --fail-on-new --format sarif --output rails.sarif

# 3. Export shared family v1 contract
node scripts/ts-rails-audit.cjs --root . --format guardrails --output guardrails-report.json
```

**Project config (`.ts-rails.json`):** validated JSON (`version: 1`), never executable JS. CLI flags override config options:

```json
{
  "version": 1,
  "mode": "typed",
  "project": "tsconfig.json",
  "paths": ["src"],
  "excludeTests": true,
  "score": true,
  "boundaries": [{ "from": "src/domain", "disallow": ["hono", "src/http"] }]
}
```

**Persistent agent rule:** merge [templates/always-on-agent-rule.md](templates/always-on-agent-rule.md) into `AGENTS.md` or `CLAUDE.md` to keep linear-endpoint and anti-abstraction rules active across sessions.

## Memory-Safe Execution

`scripts/run-audit.sh` and `scripts/run-audit.ps1` detect live system RAM, refuse to launch below 384 MB free (exit `75`), lower CPU priority on POSIX (`nice -n 10`), keep notices on `stderr`, and set `NODE_OPTIONS=--max-old-space-size=<MB>`:

| Profile | Condition | Node heap cap | Mode default |
| --- | --- | --- | --- |
| `low` | Free `< 2048 MB` or total `<= 8192 MB` | 256–512 MB | `--low-memory` (syntax) |
| `medium` | `2048–6143 MB` free and total `> 8192 MB` | 512–1024 MB | As requested |
| `high` | Free `>= 6144 MB` and total `> 8192 MB` | 1024–2048 MB | As requested |

Override with `TS_RAILS_MAX_MEM_MB`, `TS_RAILS_PRINT_MEMORY=1`, or `TS_RAILS_FORCE_MEM=1`.

## Executable Examples

| Independent package | Evidence |
| --- | --- |
| [Hono/SQLite](examples/backend/README.md) | Fast HTTP regression, injected identity, actor/tenant authz, allowlisted input, idempotency, real SQLite rollback |
| [Hono/Better Auth/Drizzle/PostgreSQL](examples/postgres-backend/README.md) | Real sessions/cookies, persisted membership, concurrent idempotency, task/outbox rollback on PostgreSQL |
| [PostgreSQL/TimescaleDB data](examples/data/README.md) | Same-client transactions, effective-role RLS, migrations, hypertables/buckets/retention on Node/Bun/Deno |

Standalone reference: [examples/hono-feature.ts](examples/hono-feature.ts) illustrates a linear, max-1-hop Hono + Zod + Drizzle endpoint with zero repository/service/mapper boilerplate.

## Repository Map

| Path | Purpose |
| --- | --- |
| [`SKILL.md`](SKILL.md) | Compact entry point, linear-endpoint rule, token budget, and routing |
| [`modes/`](modes/) | Compact per-mode workflows (`audit`, `implement`, `refactor`, `deep-refactor`) |
| [`engineering-guide.md`](engineering-guide.md) | Non-negotiable rails (R0–R12), R0a version policy, and reference map |
| [`references/`](references/) | On-demand guides for architecture, colocation, anti-slop, async, security, DBs, and runtimes |
| [`contracts/`](contracts/) | Vendored shared family report contract (`guardrails-report.schema.json`) |
| [`scripts/`](scripts/) | `run-audit.sh`, `run-audit.ps1`, `package-context.cjs`, generated `ts-rails-audit.cjs` |
| [`tool/`](tool/) | Strict TypeScript auditor sources, reporters, commands, tests, and corpus benchmarks |
| [`templates/`](templates/) | Always-on rule snippet, audit/refactor/data templates, optional folder convention, opt-in [subagent templates](templates/subagents/README.md) |
| [`examples/`](examples/) | Runnable SQLite, PostgreSQL/Better Auth/Drizzle, TimescaleDB data, and Deno worker fixtures |
| [`INSTALL.md`](INSTALL.md) | Universal installer flags, harness paths, and manual setup |

## Limitations

- Static heuristics never prove security, authorization, transaction correctness, or runtime performance; `COMPLETE` describes selected analysis coverage only.
- `SINGLE_IMPL_INTERFACE` and `PASSTHROUGH_FUNCTION` are syntactic across inspected non-test sources; they do not follow cross-package consumers, reflection, or dynamically constructed objects.
- `--mode typed` does not resolve Deno import maps or JSR (`DENO_SEMANTICS_UNSUPPORTED`); use `--integration deno-*` or native Deno commands.
- Snapshot integrations (`knip`, `dependency-cruiser`) omit target scripts, configs, assets, and workspaces; verify candidates before removing files or dependencies.
- `HANDLER_*` leads are syntactic and recognize Hono-style handlers (`c.req`, `c.json(...)`) only; they do not follow error text through helpers or other files.
- `SQL_*` leads inspect static query text inside `query`/`execute` calls without following imports, wrappers, or connecting to a database.
- `test-count` is syntactic and does not measure branch coverage or assertion quality.

## Validation

```sh
npm ci --ignore-scripts
npm --prefix examples/backend ci --ignore-scripts
npm run verify
node scripts/ts-rails-audit.cjs gate --root . --skip typecheck,test,audit
```

[CI](.github/workflows/skill-ci.yml) runs root checks, auditor tests, SQLite backend example, self-gate, `verify-repo.py` (schema SHA-256, Markdown links/anchors, and version consistency), and POSIX/Windows installer smoke tests across Linux, macOS, and Windows. `verify:data` exercises real PostgreSQL/TimescaleDB containers on Node, Bun, and Deno. Configured CI is separate from recorded local runs.

<details>
<summary><strong>Recorded historical validation snapshot — 2026-11-16 (v2.0.0)</strong></summary>

- Local example execution used Node **24.22.1**, Bun **1.3.10**, Deno **2.9.8**, PostgreSQL **17.6**, and TimescaleDB **2.22.1**. The PostgreSQL backend recorded **17 passing tests, zero skips**.
- Labeled corpus ([references/corpus.md](references/corpus.md)): 42 cases across 8 core rules (`syntax`: tp=13, fp=2, fn=1; `typed`: tp=14, fp=0, fn=0).
- The earlier 57-test v1.2 scan records remain in [references/code-evidence.md](references/code-evidence.md).

</details>

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for reproducible problems, legitimate counterexamples, negative-test requirements, and evidence rules.

## License

MIT; see [`LICENSE`](LICENSE). Third-party dependencies and server artifacts retain their own license terms.
