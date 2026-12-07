# TASK

Synthesize the final consensus review verdict for {{REVIEW_SUBJECT}} after the two-verifier discussion.

Do NOT edit files or create commits.

# VERIFIER POSITIONS AFTER DISCUSSION

{{POSITIONS_BLOCK}}

# SYNTHESIS RULES

1. Produce ONE unified, deduplicated, non-contradictory list of blocking issues for the Builder.
2. Keep every genuine defect (unmet Acceptance Criterion, bug, spec/standards violation, security/leak issue, or concrete over-engineering / unnecessary lines of code where a clearly simpler, smaller implementation covers the same functionality).
3. Drop duplicates, out-of-scope requests, contradictory demands, and trivial stylistic nitpicks.
4. Set `"approved": true` and `"issues": []` ONLY if no valid blocking issues remain after synthesis.

# OUTPUT FORMAT

Return the final consensus verdict as valid JSON inside `<review>` tags:

```json
{
  "approved": true,
  "summary": "1-2 sentence consensus summary",
  "issues": []
}
```
