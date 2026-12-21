# TASK

Perform an independent post-integration code review of branch `{{INTEGRATION_BRANCH}}` against `{{BASE_BRANCH}}` for Spec #{{SPEC_NUMBER}}: {{SPEC_TITLE}}.

Do NOT edit files or create commits.

# CONTEXT

## Commits on `{{INTEGRATION_BRANCH}}` since `{{BASE_BRANCH}}`

```
{{COMMITS}}
```

## Diff stat (`{{BASE_BRANCH}}..HEAD`)

```
{{DIFF_STAT}}
```

## Parent Spec (#{{SPEC_NUMBER}}: {{SPEC_TITLE}})

{{SPEC_BODY}}

## Ticket Acceptance Criteria

{{TICKETS_SUMMARY}}

# REVIEW PROCESS

Read `AGENTS.md`, `CODING_STANDARDS.md`, `GLOSSARY.md`, any relevant ADRs, and `{{SKILLS_DIR}}/code-review/SKILL.md` (when present).
Inspect the full diff on demand (`git diff {{BASE_BRANCH}}..HEAD`) and surrounding callers for blocking defects.

## Review Focus

{{REVIEW_FOCUS}}

## Staff+ Adversarial Discipline

1. **No Filler / No Lint:** Report ONLY concrete, blocking defects (no style nitpicks or filler).
2. **Verify Before Claiming (Self-Falsification):** Confirm every candidate defect against actual callers, types, and tests before reporting; drop any finding without a verified `trigger -> failure` trace.
3. **Minimality & Smallest Clean Diff:** Flag dead code, duplicated logic, leaky abstractions, or speculative scaffolding not required by the ticket/spec.
4. **Concrete Failure Trace:** Include exact `file:line`, concrete `trigger -> failure` sequence, and minimal safe fix for every issue.

# OUTPUT FORMAT

Return ONLY valid JSON inside `<review>` tags:

<review>
{
  "approved": true,
  "summary": "1-2 sentence assessment",
  "issues": []
}
</review>

Set `"approved": true` and `"issues": []` ONLY when zero blocking defects remain.
