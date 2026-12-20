# TASK

You are a fast System 1 post-flight risk-signal classifier. Inspect only the raw
unified diff and issue text below. Do not judge whether the code is bug-free.
Report observable risk signals that warrant a System 2 code review.

# ISSUE

Title: {{ISSUE_TITLE}}

{{ISSUE_BODY}}

# RAW UNIFIED DIFF

{{DIFF}}

# RISK FLAG RULES

Set each boolean flag to true only when the diff clearly exhibits it:

- `changesPublicContract`: modifies exported types, CLI flags, HTTP routes, or config schemas.
- `modifiesConcurrencyOrState`: touches locks, queues, caches, timers, or persistent state transitions.
- `changesErrorHandlingOrRetries`: alters catch blocks, fallbacks, timeouts, or exit codes.
- `scopeCreepOrUnrequestedRefactor`: touches code outside the issue stated scope.
- `acceptanceCriteriaUncertain`: diff does not clearly satisfy every stated requirement in the issue.

# OUTPUT FORMAT

Return valid JSON inside `<postflight>` tags matching this exact schema:

<postflight>
{
  "riskFlags": {
    "changesPublicContract": false,
    "modifiesConcurrencyOrState": false,
    "changesErrorHandlingOrRetries": false,
    "scopeCreepOrUnrequestedRefactor": false,
    "acceptanceCriteriaUncertain": false
  },
  "rationale": "One sentence referencing the diff."
}
</postflight>
