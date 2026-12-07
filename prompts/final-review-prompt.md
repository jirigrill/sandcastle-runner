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
- Minimality & abstraction quality: challenge whether the same functionality can be achieved with fewer lines of code, cleaner abstractions, and a smaller diff without dead code, duplicated logic, or unnecessary indirection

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
