# Auditor: setup, contracts and limits

The maintained auditor and tests are strict TypeScript. The legacy CommonJS executable is generated. Use findings to choose review locations; they do not establish vulnerabilities, runtime validation, authorization or production readiness.

## Prepare

Inside the skill directory, intentionally run:

```sh
npm ci --ignore-scripts
npm run build
npm run check
npm test
```

The complete pinned tool dependency set requires Node >=22.13.0; full recorded execution uses24.22.1. Compilation is explicit; audited projects need no dependency installation or compiler replacement. Instructions alone need no Node installation. Do not copy stale build outputs between revisions: build the installed sources.

TypeScript6.0.3 is loaded from this skill's absolute node_modules path. `TS_RAILS_TYPESCRIPT_PATH` deliberately overrides it with an absolute trusted API module. That executes the selected module; never choose target-controlled code. Invalid overrides fail. No ancestor/target package lookup selects the compiler implicitly.

## Modes and selected scope

```sh
# Recommended RAM-safe wrapper and token-efficient agent output
scripts/run-audit.sh --root TARGET --format agent
scripts/run-audit.sh --root TARGET --changed --format agent
scripts/run-audit.sh --root TARGET --format pr
scripts/run-audit.sh watch --root TARGET --changed-base HEAD
scripts/run-audit.sh gate --root TARGET
scripts/run-audit.sh rules --root TARGET
scripts/run-audit.sh explain SINGLE_IMPL_INTERFACE
scripts/run-audit.sh doctor --root TARGET
scripts/run-audit.sh init --root TARGET --dry-run

# Direct CLI / CI artifacts
node scripts/ts-rails-audit.cjs --root TARGET --format json --output report.json
node scripts/ts-rails-audit.cjs --root TARGET --format guardrails --output guardrails.json
node scripts/ts-rails-audit.cjs --root TARGET --path src --exclude-tests
node scripts/ts-rails-audit.cjs --root TARGET --mode typed --project tsconfig.json --score
```

## Subcommands, formats and incremental scope

- `gate [--root DIR] [--skip fmt,lint,typecheck,test,audit] [--repeat N] [--fail-on P2|P3] [--format text|json|pr] [--output FILE] [--limit N] [--gate-baseline FILE]`: runs `typecheck`, `test` (with `--repeat N` intermittent detection), `source` parsing, `unfinished`, `audit`, and a syntactic `test-count` ratchet backed by `.ts-guardrails/gate-baseline.json` (plus 3-change stall detection). On Deno projects (`deno.json(c)`), also runs native `fmt` (`deno fmt --check`), `lint` (`deno lint`), `deno task check` / `deno check --frozen`, and `deno task test` / `deno test`.
- `rules [--root DIR] [--add RULE] [--format text|json] [--output FILE]`: manages `- ` bullets in `ts/RULES.md` with deduplication; `gate` and `--format agent` emit a one-line reminder when rules exist.
- `explain [RULE] [--format text|json] [--output FILE]`: lists every rule in `RULE_CODES` (36 rules) or prints one rule's full playbook (*why*, *keep when*, *minimal*, *structural*, *verify*, *reference*).
- `deno-perms [--root DIR] [--path FILE_OR_DIR] [--format text|agent|json|pr] [--output FILE]`: cross-checks detected Deno source capabilities (`env`, `net`, `read`, `write`, `run`, `ffi`, `sys`) against `deno.json(c)` task flags (`ALLOW_ALL`, `OVER_BROAD`, `UNUSED_GRANT`, `MISSING_GRANT`) and prints least-privilege flag suggestions.
- `db-check [--root DIR] [--path FILE_OR_DIR] [--format text|agent|json|pr] [--output FILE]`: offline, read-only SQL migration DDL safety (`DESTRUCTIVE_DDL`, `LOCKING_DDL`, `MISSING_TIMEOUT_GUARD`) and Drizzle/SQL data-safety checks (`SENSITIVE_SELECT_STAR`, `TENANT_QUERY_UNSCOPED`). Never connects to any database.
- `env-check [--root DIR] [--path FILE_OR_DIR] [--format text|agent|json|pr] [--output FILE]`: read-only environment drift and secret hygiene check across Deno/Node/Bun/Hono (`UNSAFE_SECRET_FALLBACK`, `HARDCODED_SECRET_LITERAL`, `UNDOCUMENTED_ENV`, `SCATTERED_ENV_READ`, `UNBOUNDED_ENV_DUMP`) plus `--allow-env=...` suggestion. Never reads `.env` and never echoes literal secrets.
- `trace [--root DIR] [--path FILE_OR_DIR] [--max-hops N] [--limit N] [--format text|agent|json|pr] [--output FILE]`: maps Hono/Express/Fastify endpoints (plus `Deno.serve` inline handlers and `deno.json(c)` `importMap` aliases) across validation, auth/tenant signals, call-graph hops, touched files, and DB ops, flagging `PINBALL_INDIRECTION`, `UNVALIDATED_WRITE`, `NO_AUTH_SIGNAL`, and `MUTATION_NO_SCOPE`.
- `deps [--root DIR] [--all] [--format text|agent|json|pr] [--output FILE]`: read-only R0a comparison of `package.json`, `package-lock.json` (plus detection of `bun.lock`/`pnpm-lock.yaml`/`yarn.lock` and nested duplicates), installed `node_modules`, and real Deno 2.x `deno.lock` (`specifiers`, `jsr`/`npm` duplicates, `UNPINNED` imports, and `workspace` members).
- `mcp` (or standalone `node scripts/ts-rails-mcp.cjs` / `deno run ... scripts/ts-rails-mcp.cjs`): zero-dependency stdio JSON-RPC 2.0 MCP server exposing `ts_rails_audit`, `ts_rails_trace`, `ts_rails_deps`, `ts_rails_deno_perms`, `ts_rails_db_check`, `ts_rails_env_check`, `ts_rails_gate`, `ts_rails_rules`, `ts_rails_explain`, and `ts_rails_doctor`.
- `doctor [--root DIR] [--format text|json] [--output FILE]`: checks auditor version, Node (`>=22.13.0`), pinned TypeScript compiler, `npm`/`bun`/`deno`/`git`/`rg`, and target config/baseline/rules readiness. `doctor oracle` preserves the dedicated Oracle Instant Client preflight and exit codes (`0`/`1`/`2`).
- `init [--root DIR] [--dry-run] [--force]`: generates a validated `version: 1` `.ts-rails.json` tailored to the target repo.
- `watch [--root DIR] [--changed-base REF] [--path FILE_OR_DIR] [--interval-ms N] [--once] [--max-cycles N] [--limit N] [--verbose] [--fail-on-signals]`: polls Git-changed files (falling back to `--path` outside Git), emits `--format agent` on cycle 1, and prints `+`/`-` deltas afterward.
- `--changed` / `--changed-base REF`: audits only non-declaration `.ts`/`.tsx`/`.mts`/`.cts` files modified, staged, or untracked relative to `REF` (default `HEAD`, including unborn `HEAD`). Cannot be combined with `--write-baseline`. Under `--format guardrails`, incremental scans always report `INCOMPLETE` with an explicit omission.
- `--format agent` groups findings as `P2  RULE path:lines -> minimal fix`, hides `P3` leads unless `--verbose` is passed, and caps groups at `--limit` (default `10`). `--format pr` renders a compact GitHub PR Markdown table for both audit and `gate`. `--format guardrails` exports the shared family v1 schema ([contracts/README.md](../contracts/README.md)). `--output FILE` writes formatted output to a non-symlink file whose parent directory exists.
- `--max-memory-mb MB` and `--low-memory` support the RAM-safe wrapper scripts (`scripts/run-audit.sh`, `scripts/run-audit.ps1`). `--low-memory` keeps syntax mode unless `--mode typed` is explicitly set.

`syntax` is the default, with parser-only analysis and the original eight rules. Import-aware framework leads also run when recognized imports are present; see [framework signals](framework-signals.md). `.ts`, `.tsx`, `.mts`, `.cts` are inspected; declarations are context only. Repeat --path with files/directories within the root, not globs. Missing/outside paths fail. Root deno.json/deno.jsonc are inspected even with --path. Nested Deno workspace configs require explicit runs. Root realpath is canonical; discovered symlinks are skipped and listed; selected ancestors that resolve outside the root fail.

Excluded traversal directories: node_modules, .git, dist, build, coverage, .next, vendor, .turbo, .output, .nuxt, .svelte-kit. Other generated code needs explicit scope. Tests/fixtures and .test/.spec files retain `scope:test` unless excluded. This is naming classification, not reachability proof. A deliberate security toggle in a test is not a deployed vulnerability.

`typed` requires the explicit --project config or root tsconfig.json. It reads JSON configs/references, creates real Programs and obtains TypeCheckers. It never builds referenced projects or executes compiler plugins. Missing declarations/references/dependencies and all compiler diagnostics are visible and make analysis INCOMPLETE. No silent fallback to syntax. Selected files absent from resolved Programs are OUTSIDE_PROJECT, not silently clean. Resolve dependencies in the target only as a separately authorized project task.

Colocated Deno `_test.ts`/`_test.tsx`/`_test.mts`/`_test.cts` and basename `test.ts` variants are classified as tests alongside `.test`/`.spec`; similarly named source such as `test_driver.ts` or `latest_test_helper.ts` remains source. Classification remains a convention. `--exclude-tests` records the excluded paths. With excluded tests or an explicitly narrowed path, the tests score is unevaluated and carries no missing-test evidence.

The Program adapter does **not** resolve Deno import maps/JSR/runtime libraries. If no tsconfig exists but a Deno config does, or --project selects deno.json/deno.jsonc, it emits `DENO_SEMANTICS_UNSUPPORTED` and inspects zero source files semantically. When no Program can be created, the root diagnostic is retained without repeating OUTSIDE_PROJECT for every selected file. This is a tool capability limitation, not proof of a project defect. See [Deno verification](runtime-deno.md) for native checks that preserve the audited target.

Programs may read supporting source/declarations outside --path but within the audited root, plus the explicitly trusted compiler's library directory. Out-of-root symlink reads are rejected; workspace packages outside root require choosing an appropriate common root. `semantic.projects`, contextFiles and externalReads report context. Limits: source2MiB by default, declarations16MiB, total semantic128MiB and20000 reads. Library declarations such as lib.dom exceed the source-file budget. These are resource guards, not an OS sandbox or a general termination guarantee for every input.

Typed JSON detection uses actual default-library JSON.parse/Body.json signatures and the verified Node/Undici BodyMixin.json declaration, including callable aliases; serializers and shadowed globals are excluded. It does not prove custom validation or follow arbitrary data flow. Typed Promise.all detects builtin signatures and selected constant bind aliases; small finite tuples (default limit16) can discharge a map lead. Arrays, large/rest tuples and other unproved bounds retain leads. Custom concurrency helpers and arbitrary aliases are not solved.

Typed mode emits a resolved import/reexport graph; --score or configured boundaries also enable it. Type-only edges are distinguished, and runtime cycle leads contain an actual closed cycle. See [quality dimensions](quality-score.md) for normalization, complexity, delegation and test-evidence limits. File length and folder names alone establish no defect.

## Configuration

Explicit `--config FILE` reads a version1 JSON object (max1MiB); no automatic JS configuration loading. Unknown options/rules, invalid booleans, nonpositive thresholds and invalid integrations fail. CLI options override config; omitted values use defaults. API options use the same validation.

```json
{
  "version": 1,
  "mode": "typed",
  "project": "tsconfig.json",
  "paths": ["src"],
  "excludeTests": true,
  "score": true,
  "concurrencyLimit": 16,
  "complexityLimit": 15,
  "cloneMinTokens": 60,
  "rules": { "NON_NULL_ASSERTION": false },
  "boundaries": [{ "from": "src/domain", "disallow": ["hono", "src/http"] }]
}
```

Rules are review policies, not security exceptions. Disabled rules do not convert an incomplete scan into a complete one. Do not require comments or suppressions per valid occurrence.

## Rules

All results are P2/P3 HEURISTIC, never automatic P0/P1.

| Original rule | Recognizes and limits |
| --- | --- |
| EXPLICIT_ANY | Explicit any AST keyword; interop/generics may be valid; implicit any belongs to compiler diagnostics |
| NON_NULL_ASSERTION | Postfix assertion; review the established invariant |
| RETURN_IN_FINALLY | A return exits cleanup in the current function and can replace an earlier return or thrown value. Nested functions have their own return target. |
| AWAIT_ASYNC_FOREACH | Typed mode resolves an awaited array or readonly-array `forEach` and a promise-returning callback. The array method discards those promises. |
| EMPTY_CATCH | No statements, including comment-only catches; deliberate probes/fallbacks can be valid |
| UNVALIDATED_JSON_CAST | Direct raw JSON assertions including await/conditional/logical forms, and `req.json<T>()` type arguments other than `unknown`; syntax cannot distinguish every serializer, typed refines builtin signatures |
| AUTH_SECURITY_DISABLED | Literal true at two option names; syntax name alone proves no auth reachability |
| POTENTIALLY_UNBOUNDED_CONCURRENCY | Promise.all map; typed discharges only statically small finite tuples, not arbitrary bounds |
| TS_SUPPRESSION | Directive-shaped @ts-ignore/@ts-nocheck at parser comment boundaries; not a full simulation of compiler directive placement |
| BROAD_DENO_PERMISSIONS | Direct Deno task run/test/serve/bench -A/--allow-all before script/--; root configs only, no shell expansion |
| HANDLER_ERROR_LADDER | Two or more handlers in one file, each with 2+ `if` branches in a `catch` or 2+ `instanceof` guards. Reported once per file with every line; one shared failure function is the fix, not a finding |
| HANDLER_MULTIPLE_TRY | Second `try` in one handler; a deliberate best-effort step can be valid |
| HANDLER_COMPOUND_GUARD | More than four checks over at least two fields, joined with top-level `\|\|`, whose branch returns a response; narrowing a single field is ignored |
| HANDLER_DB_ERROR_CODE | `.code === "<SQLSTATE>"` or `.errorNum === N` in a file with handlers and a service/repository import; colocated modules with their own SQL are ignored |
| HANDLER_ERROR_LEAK | `.message`, directly or through a local variable, inside `c.json/text/html/body(..., 5xx)` with a literal status; it does not follow helpers or prove that the text is sensitive |

`HANDLER_*` rules need a function of up to two parameters whose first one is used as a Hono context (`c.req` or `c.json(value)`). Express/Fastify handlers are not recognized. See the [handler shape](hono.md#handler-shape-in-controller-based-repositories).

Deno supports separate --config/-c/--import-map values. Wrappers, compound flags, task indirection, variables and unrecognized options may be missed. Inspect the actual deployment permissions.

Additional rules and counterexamples are documented in [framework signals](framework-signals.md), [quality](quality-score.md) and [external integration](#external-tools). PostgreSQL and TimescaleDB have independent [PostgreSQL](postgresql.md)/[TimescaleDB](timescaledb.md) guides and real executable tests. The auditor does not infer transactions, RLS, schema invariants, indexes, retention or aggregate safety from arbitrary dynamic SQL. It never connects to a database or executes migrations/EXPLAIN.

## Baselines and SARIF

```sh
node scripts/ts-rails-audit.cjs --root TARGET --write-baseline /reports/rails-baseline.json
node scripts/ts-rails-audit.cjs --root TARGET --baseline /reports/rails-baseline.json --fail-on-new
node scripts/ts-rails-audit.cjs --root TARGET --format sarif
```

Baselines are versioned, validated JSON (max8MiB), matched to normalized selected paths, mode/project, rules and analysis options. Fingerprints use rule, relative file, normalized AST context and occurrence; unrelated line insertion remains known. Identical occurrences can become ambiguous when inserted/reordered. Context changes can intentionally make a lead new. No global security identity is claimed.

Baseline comparison reports added/known/absent and comparable. Incomplete scans never label absent findings fixed; mismatched policy/scope fails. Known leads remain visible. --fail-on-new requires --baseline and returns2 only for new leads after valid comparison. Errors/incomplete always return1.

--write-baseline is explicit report output. It requires a complete scan and dedicated .json destination, rejects source/reserved configuration paths and symlinks, creates exclusively by default, and requires --replace-baseline to replace a valid existing baseline. Parent directories must already exist. Comparison and overwrite of the same baseline in one invocation are rejected. A baseline write is a modification: for read-only audits place it outside the target in an authorized report directory.

SARIF2.1.0 includes relative encoded locations, heuristic rule metadata, fingerprints and execution diagnostics. Structural validation against the official schema is exercised by tests; URI encoding has explicit regressions. INCOMPLETE yields executionSuccessful:false and nonzero exit, not a clean upload. CI Code Scanning upload is not performed automatically.

## External tools

`--integration knip` and `--integration dependency-cruiser` explicitly launch skill-pinned executables in separate processes with controlled temporary snapshots, 30-second timeout and8MiB output limit. NODE_OPTIONS/NODE_PATH are removed in the child. This is process separation, not an OS security sandbox.

Only successfully inspected selected TypeScript source text, sanitized root dependency inventories and tool-owned JSON configs are copied. No project scripts, executable configuration, node_modules, exports/workspaces or custom compiler plugins are copied. All installed Knip plugins are disabled. Temporary files are outside the target and removed afterward. A root package manifest contributes to configsInspected only when this integration reads it. Symlinked/oversized manifest input fails visibly.

Knip6.45.1 contributes possible unused files/exports/dependencies; dependency-cruiser18.7.2 contributes cycle leads. Fixed snapshot entry preference is src/index.ts, index.ts, src/main.ts, main.ts, then first selected path. Missing assets, non-TS entrypoints, config-only dependencies and workspace roots can make legitimate code appear unused. This is deliberately bounded source-snapshot triage, not the tools' full native project analysis; inspect context before removal. Module aliases/assets/custom resolvers are not reproduced. A requested tool that is missing, fails, times out or returns invalid output makes the scan INCOMPLETE. No automatic installs, fixes or target configuration execution occur.

For promise linting use the opt-in [typed ESLint recipe](../tool/src/recipes/typed-eslint.ts) in a trusted project. Its pinned typescript-eslint8.73.0 / ESLint10.15.0 rules are tested on real positive/negative typed code. The auditor does not invoke a target linter, test or build automatically.

## API and exits

`getTS(root?)`, `files(root, options?)`, `audit(root, ts, options?)` and `scan(root, ts, options?)` remain exported by scripts/ts-rails-audit.cjs after build. audit returns a report; scan retains Finding[] and throws on INCOMPLETE. Original options paths/excludeTests/maxFileBytes remain supported. JSON schemaVersion1 and original fields are retained; typed/graph/score/baseline/integration sections are additive and graph/score versioned independently. Default syntax output omits optional sections unless requested.

| Result | Exit | Meaning |
| --- | --- | --- |
| COMPLETE | 0 | Selected checks completed; leads may exist |
| INCOMPLETE or usage/config/compiler error | 1 | Inspect diagnostics; no clean-audit inference |
| COMPLETE + --fail-on-signals and leads | 2 | Explicit signal policy, not confirmed insecurity |
| COMPLETE + --fail-on-new and new leads | 2 | Explicit regression policy |

Ordering is deterministic and locations are one-based/root-relative. Original parser checks preserve successful-file findings when others fail. No-source scope is INCOMPLETE. Existing declaration/build/test exclusions remain visible. Use [corpus](corpus.md), [measurement artifact](../docs/verification/benchmark-v2.json) and [verification record](../docs/verification/2026-11-16-v2.md) for actual evidence, not generalized accuracy/performance claims.

## Deno integrations

For a Deno project the syntax rules cannot resolve import maps or JSR, and `typed` reports `DENO_SEMANTICS_UNSUPPORTED`. The Deno integrations run the project's own tools instead:

```sh
node scripts/ts-rails-audit.cjs --root TARGET --integration deno-check --integration deno-lint --integration deno-graph --integration deno-audit
```

Each runs in a temporary snapshot made of the inspected sources plus `deno.json(c)`, its `importMap` file and `deno.lock` as **data**. `.env`, certificates, `node_modules`, scripts and other configuration are never copied and the audited tree is never written. Deno's own cache is written outside the target. A missing `deno` executable, missing configuration, an unexpected output shape or a timeout makes the report `INCOMPLETE`; none of them is reported as clean. Parsers are pinned to Deno 2.9.8 output.

| Integration | Runs | Finding | Notes |
| --- | --- | --- | --- |
| `deno-check` | `deno check` over every snapshot file | `DENO_TYPE_ERROR` (P2) | Finds errors in files no entrypoint reaches, which `deno check src/main.ts` misses |
| `deno-lint` | `deno lint --json` with the project's lint config | `DENO_LINT` (P3) | `no-explicit-any` and `no-non-null-assertion` are not repeated; `EXPLICIT_ANY` and `NON_NULL_ASSERTION` own them |
| `deno-graph` | `deno info --json` per entrypoint | `DENO_UNREACHABLE_FILE` (P3) | Entrypoints: conventional `main/mod/index/server/app` (root or `src/`), files named in `deno.json` tasks/exports, all test files. No entrypoint found → `INCOMPLETE`. Dynamic imports with computed specifiers, scripts and Lambda handlers can be false positives |
| `deno-audit` | `deno audit` | `DENO_AUDIT_ADVISORY` (P2 for high/critical, otherwise P3) on `deno.lock` | Requires `deno.lock` (without it Deno reports no vulnerabilities, a false clean result). Sends package names and versions to the Deno advisory service. Each advisory is tagged `reachable from entrypoints` or `not in the entrypoint graph`; an advisory is a lead for `R0a`-compliant upgrade work, not a reason to upgrade blindly |

These findings come from the project's tools, so they are evidence of what Deno reports, not a security grade. They do not feed `--score`.

## SQL interpolation rules

`SQL_STRING_INTERPOLATION` and `SQL_DYNAMIC_IDENTIFIER` (P2, heuristic) inspect `execute`, `executeMany`, `query` and `queryStream` calls, whatever the receiver, whose static text looks like a SQL statement and which interpolate or concatenate something that is not a constant of the same file. Numbered placeholders (`` :${n} ``, `` $${n} ``), string/number literals and same-file `const` fragments are cleared; parameters, imports, calls and shadowed names are leads. They do not follow imports, wrappers or call sites and do not prove injection. A request-controlled value in a clause position is the case to review first. See [Oracle](oracle.md) for the Oracle context and the `doctor oracle` environment preflight (`node scripts/ts-rails-audit.cjs doctor oracle --root TARGET`).
