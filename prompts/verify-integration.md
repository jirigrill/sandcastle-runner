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

Read `AGENTS.md`, `CODING_STANDARDS.md`, `GLOSSARY.md`, and `{{SKILLS_DIR}}/code-review/SKILL.md`.
Inspect the full diff (`git diff {{BASE_BRANCH}}..HEAD`) and surrounding callers for blocking defects.

## Mandatory 4-Point Anti-Shortcut Checklist

1. **Fixture & asset authenticity:** Reject fabricated/hardcoded API fixtures, synthetic or near-silent audio/media assets, or placeholder stubs masquerading as real integrations.
2. **`CODING_STANDARDS.md` property-test coverage:** Verify structure-aware `fast-check` property-based tests exist where invariants apply and actually exercise non-trivial branches (not vacuous/empty inputs).
3. **Boot / initial-state symmetry:** Check cold boot vs warm state transitions, initialization defaults, and teardown/cleanup symmetry (timers, listeners, abort controllers, temp files).
4. **UTC rollover, staleness & 5xx negative-caching:** Trace midnight UTC vs local date rollovers, upstream publication lag/staleness, and non-2xx/404/5xx responses so transient failures never poison caches or leak resources.

## Staff+ Adversarial Discipline

- Report ONLY concrete, blocking defects (no style nitpicks or filler).
- Verify every finding against actual callers, types, and tests before reporting.
- Include `file:line`, concrete trigger -> failure trace, and minimal safe fix for every issue.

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
