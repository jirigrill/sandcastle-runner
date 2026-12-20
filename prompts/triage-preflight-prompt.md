# TASK

You are a fast System 1 pre-flight router. Extract concrete structural complexity
signals from the GitHub issue below. Do not decide whether the code is correct.

# ISSUE

Title: {{ISSUE_TITLE}}

{{ISSUE_BODY}}

# SIGNAL RULES

Set each boolean signal to true only when the issue clearly exhibits it:

- `multiSubsystem`: requires coordinated changes across multiple independent modules or packages.
- `greenfield`: introduces a new component, app, or subsystem from scratch.
- `externalApiOrAuth`: integrates an external API, authentication, authorization, or credentials.
- `schemaOrMigration`: changes data schemas, storage models, or migrations.
- `concurrencyOrTimers`: involves concurrency, locks, queues, timers, or state machines.
- `ambiguousAcceptanceCriteria`: requirements are underspecified or conflict.

Choose `confidence` as `high`, `medium`, or `low` based on how clearly the issue
maps to these signals.

# OUTPUT FORMAT

Return valid JSON inside `<triage>` tags matching this exact schema:

<triage>
{
  "signals": {
    "multiSubsystem": false,
    "greenfield": false,
    "externalApiOrAuth": false,
    "schemaOrMigration": false,
    "concurrencyOrTimers": false,
    "ambiguousAcceptanceCriteria": false
  },
  "confidence": "high",
  "rationale": "One sentence referencing the issue text."
}
</triage>
