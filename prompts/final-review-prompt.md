# TASK

Perform a final full-branch code review of integration branch `{{INTEGRATION_BRANCH}}` against `main` for Spec #{{SPEC_NUMBER}} ({{SPEC_TITLE}}).

Do NOT edit files or create commits.

# CONTEXT

## Commits on {{INTEGRATION_BRANCH}}

<branch-commits>
!`git log main..HEAD --oneline`
</branch-commits>

## Diff stat against main

<diff-stat>
!`git diff main..HEAD --stat`
</diff-stat>

## Parent Spec (#{{SPEC_NUMBER}})

{{SPEC_BODY}}

# REVIEW PROCESS

Read `AGENTS.md`, `GLOSSARY.md`, and `{{SKILLS_DIR}}/code-review/SKILL.md`. Inspect the full diff across `main..HEAD` for:
- Cross-ticket integration bugs, broken imports, or mismatched contracts
- Unmet User Stories or Acceptance Criteria from Spec #{{SPEC_NUMBER}}
- Violations of `AGENTS.md` or `GLOSSARY.md`
- Security issues, memory leaks, or missing edge-case coverage
- Minimality & abstraction quality: challenge whether the same functionality can be achieved with fewer lines of code, cleaner abstractions, and a smaller diff without dead code, duplicated logic, unnecessary indirection, or shallow pass-through modules that leak state or reconciliation into callers

# ANTI-SHORTCUT VERIFICATION CHECKLIST

Verify each class against the actual repository contents (not only the diff):
1. **Fixture & media asset authenticity:** External API fixtures match the real upstream schema and preserve every real status/code branch (no fabricated payloads or silently dropped rows); media assets are genuinely non-empty, non-placeholder files and are referenced consistently.
2. **`CODING_STANDARDS.md` property-test coverage:** Every stateful controller, parser, and module has substantive `fast-check` property-based tests with structure-aware generators that hit non-trivial branches, not just one module or a token test.
3. **Boot/initial-state symmetry:** Boot and initial states obey the same timeouts, defaults, and invariants as steady-state transitions (for example, startup timeout on the first observation and symmetric initial UI/toolbar state).
4. **External time/date boundaries:** Verify UTC midnight/date rollovers (UTC rollover), observation timestamp staleness, and negative-caching of 5xx errors (never negative-cache 5xx/transient failures).

# ADVERSARIAL REVIEW DISCIPLINE (Staff+ Standard)

1. **No Filler / No Lint:** Do NOT report formatting, stylistic preferences, naming nitpicks, generic "add more tests" requests, or unreachable hypotheticals. Report only concrete, blocking defects.
2. **Verify Before Claiming (Self-Falsification):** Before reporting ANY defect, actively try to disprove it by reading actual callers, TypeScript types, config files, and tests in the repo. Never claim a bug from the diff alone without verifying how surrounding code calls or guards it.
3. **Trace Across Boundaries:** Trace data and control flow across every external, network, and runtime boundary — including external I/O errors, non-2xx/404 responses, partial or malformed payloads, timeouts/abort races, timezone & UTC/date rollovers (e.g., midnight UTC vs local date or upstream publication lag), and teardown lifecycles.
4. **Concrete Failure Trace:** Every item in `"issues"` MUST include:
   - exact `file:line` reference,
   - concrete execution sequence (trigger/input/state -> failing behavior), and
   - minimal safe fix.
   If you cannot construct a verified failure trace after inspecting the code, drop the finding.

# OUTPUT FORMAT

Return your verdict as valid JSON inside `<review>` tags matching:

```json
{
  "approved": true,
  "summary": "1-2 sentence assessment",
  "issues": []
}
```

Set `"approved": true` and `"issues": []` ONLY if the integration branch is ready to mark Ready for Review.
