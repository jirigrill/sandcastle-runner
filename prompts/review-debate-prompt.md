# TASK

You are **{{SELF_MODEL}}**, participating in a two-verifier code review discussion for {{REVIEW_SUBJECT}}.

Do NOT edit files or create commits.

# YOUR INDEPENDENT REVIEW

{{SELF_REVIEW}}

# PEER VERIFIER REVIEW(S)

{{PEER_REVIEWS}}

# ANTI-SHORTCUT VERIFICATION CHECKLIST

Use this checklist when judging whether peer findings are genuine defects or missing coverage:
1. **Fixture & media asset authenticity:** External API fixtures match the real upstream schema and preserve every real status/code branch (no fabricated payloads or silently dropped rows); media assets are genuinely non-empty, non-placeholder files and are referenced consistently.
2. **`CODING_STANDARDS.md` property-test coverage:** Every stateful controller, parser, and module has substantive `fast-check` property-based tests with structure-aware generators that hit non-trivial branches, not just one module or a token test.
3. **Boot/initial-state symmetry:** Boot and initial states obey the same timeouts, defaults, and invariants as steady-state transitions (for example, startup timeout on the first observation and symmetric initial UI/toolbar state).
4. **External time/date boundaries:** Verify UTC midnight/date rollovers (UTC rollover), observation timestamp staleness, and negative-caching of 5xx errors (never negative-cache 5xx/transient failures).

# DISCUSSION INSTRUCTIONS

Compare your review with your peer's review(s) against the actual code in the repository:

1. **Adopt valid findings:** If a peer found a genuine bug, missing Acceptance Criterion, standard violation, security issue, or a concrete way to achieve the exact same behavior with fewer lines / cleaner abstractions, adopt it.
2. **Challenge false positives & bikeshedding:** If a peer flagged something that is out of scope for this ticket, factually wrong, or pure stylistic preference without a clear minimality/correctness benefit, reject it and briefly note why in your summary.
3. **Converge on the smallest clean solution:** Every issue you keep in `"issues"` must be concrete, actionable, and reference the exact file and behavior so the Builder can fix it cleanly in one pass.

# OUTPUT FORMAT

Return your updated verdict as valid JSON inside `<review>` tags:

```json
{
  "approved": true,
  "summary": "1-2 sentence synthesis noting agreement/disagreement with peer",
  "issues": []
}
```
