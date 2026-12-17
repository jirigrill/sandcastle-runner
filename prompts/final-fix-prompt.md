# TASK

Fix all issues raised by the final full-branch code review on `{{INTEGRATION_BRANCH}}` for Spec #{{SPEC_NUMBER}} ({{SPEC_TITLE}}).

# ISSUES TO FIX

{{ISSUES_BLOCK}}

# EXECUTION

1. Read `AGENTS.md` and `GLOSSARY.md`.
2. Fix every listed issue cleanly with tests covering any behavioral fixes.
3. Run `{{VERIFY_COMMAND}}` (and `pnpm test:e2e` if present) and ensure everything passes with zero warnings.
4. Commit your changes cleanly on `{{INTEGRATION_BRANCH}}` and leave the working tree clean.
5. Once complete, output `<promise>COMPLETE</promise>`.
