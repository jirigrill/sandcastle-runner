# TASK

Write the GitHub Pull Request body for branch `{{INTEGRATION_BRANCH}}` (base: `main`) implementing {{SCOPE_DESCRIPTION}} of Spec #{{SPEC_NUMBER}} ({{SPEC_TITLE}}).

Do NOT edit files or create commits.

# INSTRUCTIONS

1. Read `{{SKILLS_DIR}}/pr/SKILL.md` and `GLOSSARY.md` in the repository root.
2. Follow the template and rules in `{{SKILLS_DIR}}/pr/SKILL.md` strictly:
   - `## Summary`
     - For large or spec-level PRs (>500 lines or multi-ticket), open with **2–3 sentences of introductory context** explaining the user-facing goal and scope before any visual.
     - Include the smallest clear visual(s) (file tree, diff sketch, call tree, or Mermaid diagram) using `GLOSSARY.md` terms.
     - **Accompany every visual/diagram with concise supporting text** explaining what it shows and why it matters — never dump bare visuals without context.
   - `## Evidence`
     - Map each key Spec requirement / completed ticket to concrete **Before / After** verification evidence (commands, test counts, outputs from `pnpm verify` / `pnpm test:e2e`).
     - Explicitly state **verification limits** (e.g., offline-only / mocked upstream feeds, live endpoints or manual checks not exercised in CI).
   - `## Merge Danger`
     - `**Door:**` one-way or two-way, plus brief rationale.
     - `**Blast Radius:**` one-word description + brief note on potential ramifications.
     - Explicitly check and note whether **binary assets** (audio, images, fonts, etc.) are committed to git history and their size/reversibility impact.
3. Skip all preambles and keep prose brief.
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
