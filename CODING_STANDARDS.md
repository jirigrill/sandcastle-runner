# Coding Standards

Engineering standards for `sandcastle-runner`.

## TypeScript & Modules

- ESM (`"type": "module"`) with `NodeNext` resolution — use `.js` extensions on relative imports.
- `strict: true` and `noUncheckedIndexedAccess: true` must stay clean (`pnpm typecheck`).
- Avoid `any`; narrow unknown errors and validate external JSON/CLI payloads with `zod`.
- Keep pure logic (CLI parsing, config resolution, DAG scheduling, process matching, prompt formatting) decoupled from host side effects (`execFile`, `gh`, `git`, Sandcastle `run`) so it is directly testable without network or subprocess mocking hacks.

## Verification & Testing

- `pnpm verify` runs `typecheck` + `lint` + `test` and must stay fast (<5s) and 100% zero-network.
- Prefer behavior-focused unit tests in `tests/*.test.ts`.
- Use structure-aware `fast-check` property-based tests for invariants across inputs (e.g. DAG topological ordering & concurrency bounds, CLI/config precedence, shell quoting round-trips, PID matching safety). Ensure generators actually exercise non-trivial branches rather than vacuous/empty inputs.

## Linting Guardrails

- ESLint (`eslint.config.mjs`) enforces zero unused vars, no floating `any` leaks, `eqeqeq`, and consistent TypeScript hygiene across `src/` and `tests/`.
