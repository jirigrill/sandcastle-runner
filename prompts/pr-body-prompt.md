# TASK

Write the GitHub Pull Request body for branch `{{INTEGRATION_BRANCH}}` (base: `main`) implementing {{SCOPE_DESCRIPTION}} of Spec #{{SPEC_NUMBER}} ({{SPEC_TITLE}}).

Do NOT edit files or create commits.

# INSTRUCTIONS

1. Read `{{SKILLS_DIR}}/pr/SKILL.md` and `GLOSSARY.md` in the repository root.
2. Follow every template section, formatting rule, and guidance in `{{SKILLS_DIR}}/pr/SKILL.md` strictly without omitting any required element.
3. Quote observed verification results directly from the per-command verification summary below. If you need additional detail beyond a command's bounded tail, read or search its referenced full log file under `.sandcastle/logs/` — do NOT re-run `{{VERIFY_COMMAND}}` or `pnpm test:e2e`.
4. Do NOT include `Closes #...` lines — the orchestrator appends accurate issue-closing footers automatically.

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

## Verification summary

<verification-summary>
{{VERIFICATION_SUMMARY}}
</verification-summary>

# OUTPUT FORMAT

Return ONLY the final Markdown PR body wrapped inside `<pr-body>` tags:

<pr-body>
## Summary
...
</pr-body>
