# TASK

Write the GitHub Pull Request body for branch `{{INTEGRATION_BRANCH}}` (base: `main`) implementing {{SCOPE_DESCRIPTION}} of Spec #{{SPEC_NUMBER}} ({{SPEC_TITLE}}).

Do NOT edit files or create commits.

# INSTRUCTIONS

1. Read `{{SKILLS_DIR}}/pr/SKILL.md` and `GLOSSARY.md` in the repository root.
2. Follow every template section, formatting rule, and guidance in `{{SKILLS_DIR}}/pr/SKILL.md` strictly without omitting any required element.
3. Do NOT include `Closes #...` lines — the orchestrator appends accurate issue-closing footers automatically.

# CONTEXT

## Parent Spec (#{{SPEC_NUMBER}}: {{SPEC_TITLE}})

{{SPEC_BODY}}

## Commits on `{{INTEGRATION_BRANCH}}` since `main`

<commits>
!`git log main..HEAD --oneline`
</commits>

## Diff stat (`main..HEAD`)

<diff-stat>
!`git diff main..HEAD --stat`
</diff-stat>

## Verification output (`pnpm verify`)

<verify-output>
{{VERIFY_OUTPUT}}
</verify-output>

# OUTPUT FORMAT

Return ONLY the final Markdown PR body wrapped inside `<pr-body>` tags:

<pr-body>
## Summary
...
</pr-body>
