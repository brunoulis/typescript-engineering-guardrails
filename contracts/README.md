# Shared Engineering Guardrails report

Optional `--format guardrails` exports the versioned data contract in `guardrails-report.schema.json`. Existing formats (`text`, `json`, `sarif`, `agent`, `pr`), defaults, and exit policies remain unchanged. No shared runtime is required.

This schema is vendored identically in the five independent repositories. Canonical source: `cpp-engineering-guardrails/contracts/guardrails-report.schema.json`. Change its version and review all five exports together when changing its semantics.

- `producer.skill` is `typescript-engineering-guardrails` and `producer.tool` is `ts-rails-audit`.
- `analysisStatus` describes selected analysis coverage, not code quality. `scope.complete` equals whether `analysisStatus` is `COMPLETE`.
- Empty scope, diagnostics/parse errors, skipped files, and incremental `--changed` runs produce explicit `omissions` and report `INCOMPLETE`.
- Checks record actual execution; target runtime tests not executed are recorded as `runtime-tests` with status `UNVERIFIED`.
- Unknown counts/revision are `null`. Measurements without values remain `UNMEASURED` (currently `[]`).
- Findings default to `REVIEW`, never automatically `FIXED`. Original severities (`P2`/`P3`), confidence (`heuristic`), and evidence are preserved.

Schema SHA-256 for v1: `b496bfa55ad5414d8dcd0446c134afaad176d60919d54557bf50452e9d0b11e1` (LF) / `6f56627818c37fc883ae6d7fa01e7153a546e3895ea66ad993e6f4f5fcde33f8` (CRLF).
