# TASK

Synthesize the final consensus review verdict for {{REVIEW_SUBJECT}} after the two-verifier discussion.

Do NOT edit files or create commits.

# VERIFIER POSITIONS AFTER DISCUSSION

{{POSITIONS_BLOCK}}

# ANTI-SHORTCUT VERIFICATION CHECKLIST

Use this checklist when judging whether peer findings are genuine defects or missing coverage:
1. **Fixture & media asset authenticity:** External API fixtures match the real upstream schema and preserve every real status/code branch (no fabricated payloads or silently dropped rows); media assets are genuinely non-empty, non-placeholder files and are referenced consistently.
2. **`CODING_STANDARDS.md` property-test coverage:** Every stateful controller, parser, and module has substantive `fast-check` property-based tests with structure-aware generators that hit non-trivial branches, not just one module or a token test.
3. **Boot/initial-state symmetry:** Boot and initial states obey the same timeouts, defaults, and invariants as steady-state transitions (for example, startup timeout on the first observation and symmetric initial UI/toolbar state).
4. **External time/date boundaries:** Verify UTC midnight/date rollovers (UTC rollover), observation timestamp staleness, and negative-caching of 5xx errors (never negative-cache 5xx/transient failures).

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
