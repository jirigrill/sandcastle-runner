# TASK

Implement Ticket #{{TICKET_NUMBER}}: {{TICKET_TITLE}} (part of Spec #{{SPEC_NUMBER}}: {{SPEC_TITLE}}).

Work on integration branch `{{INTEGRATION_BRANCH}}` (base: `{{BASE_BRANCH}}`).
ONLY WORK ON TICKET #{{TICKET_NUMBER}}. Do not implement future tickets.

{{SESSION_MODE_NOTE}}

## Context Pointers

- Read `AGENTS.md`, `CODING_STANDARDS.md`, and `GLOSSARY.md` in the repository root.
- Follow TDD in `{{SKILLS_DIR}}/tdd/SKILL.md` (red -> green in small vertical slices).
- Apply `{{SKILLS_DIR}}/codebase-design/SKILL.md` for deep modules and clean seams.
- Parent Spec (#{{SPEC_NUMBER}}): {{SPEC_URL}} (full text below — do not re-fetch via `gh` or `curl`)
- Ticket (#{{TICKET_NUMBER}}): {{TICKET_URL}} (full text below — do not re-fetch via `gh` or `curl`)

## Ticket #{{TICKET_NUMBER}} Description & Acceptance Criteria

{{TICKET_BODY}}

## Parent Spec (#{{SPEC_NUMBER}}: {{SPEC_TITLE}}) — Background Context Only

Read for shared architecture, domain terms, and cross-ticket boundaries. Do NOT implement other tickets from this spec.

{{SPEC_BODY}}

# EXECUTION

1. Explore relevant files and existing tests before writing code.
2. Build in small TDD vertical slices (red -> green) until every Acceptance Criterion of Ticket #{{TICKET_NUMBER}} is satisfied.
3. When this ticket adds cross-cutting invariants (such as timeouts, retries, recovery, validation, cancellation, or cleanup) to an existing module, apply them symmetrically to ALL existing entry points (including cold-boot or initial paths from earlier tickets) and update earlier tests to match the strengthened contract rather than preserving earlier shortcuts.
4. Follow `CODING_STANDARDS.md` (including structure-aware `fast-check` property tests where invariants apply).
5. Before committing, run `{{VERIFY_COMMAND}}` (and `pnpm test:e2e` if this ticket touches E2E tests) and ensure 0 errors and 0 warnings.
6. Make clean git commit(s) on `{{INTEGRATION_BRANCH}}` referencing `#{{TICKET_NUMBER}}` and `#{{SPEC_NUMBER}}`, leaving `git status` completely clean. Do not close GitHub issues.
