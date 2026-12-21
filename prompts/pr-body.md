# TASK

Write the GitHub Pull Request body for branch `{{INTEGRATION_BRANCH}}` (base: `{{BASE_BRANCH}}`) implementing {{SCOPE_DESCRIPTION}} of Spec #{{SPEC_NUMBER}} ({{SPEC_TITLE}}).

Do NOT edit files or create commits.

# INSTRUCTIONS

1. Read `{{SKILLS_DIR}}/pr/SKILL.md` and `GLOSSARY.md` in the repository root.
2. Follow every template section and formatting rule in `{{SKILLS_DIR}}/pr/SKILL.md`.
3. Quote observed verification results from the verification summary below — do NOT re-run `{{VERIFY_COMMAND}}` or `pnpm test:e2e`.
4. Do NOT include `Closes #...` lines — the orchestrator appends issue-closing footers automatically.

# CONTEXT

## Parent Spec (#{{SPEC_NUMBER}}: {{SPEC_TITLE}})

{{SPEC_BODY}}

## Commits on `{{INTEGRATION_BRANCH}}` since `{{BASE_BRANCH}}`

```
{{COMMITS}}
```

## Diff stat (`{{BASE_BRANCH}}..HEAD`)

```
{{DIFF_STAT}}
```

## Verification Summary

```
{{VERIFICATION_SUMMARY}}
```

# OUTPUT FORMAT

Return ONLY the final Markdown PR body inside `<pr-body>` tags:

<pr-body>
## Summary
...
</pr-body>
