# TASK

Write the GitHub Pull Request body for branch `{{INTEGRATION_BRANCH}}` (base: `main`) implementing {{SCOPE_DESCRIPTION}} of Spec #{{SPEC_NUMBER}} ({{SPEC_TITLE}}).

Do NOT edit files or create commits.

# INSTRUCTIONS

1. Read `{{SKILLS_DIR}}/pr/SKILL.md` and `GLOSSARY.md` in the repository root.
2. Follow the template and rules in `{{SKILLS_DIR}}/pr/SKILL.md` strictly:
   - `## Summary` (smallest clear visual: file tree, diff sketch, or call tree using `GLOSSARY.md` terms)
   - `## Evidence` (concrete Before / After verification evidence from the commits and `pnpm verify` output below)
   - `## Merge Danger` (`**Door:**` one-way or two-way, `**Blast Radius:**` one-word description + brief note if needed)
3. Skip all preambles and keep prose brief.
4. Do NOT include `Closes #...` lines — the orchestrator appends accurate issue-closing footers automatically.

# CONTEXT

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
