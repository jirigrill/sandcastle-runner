# TASK

Implement GitHub ticket #{{TASK_ID}}: {{ISSUE_TITLE}} (part of Spec #{{SPEC_NUMBER}}: {{SPEC_TITLE}}).

Work on branch `{{INTEGRATION_BRANCH}}`, committing cleanly directly on that branch.
ONLY WORK ON TICKET #{{TASK_ID}}. Do not implement future tickets.

## Ticket #{{TASK_ID}} Description & Acceptance Criteria

{{ISSUE_BODY}}

## Parent Spec (#{{SPEC_NUMBER}}: {{SPEC_TITLE}}) — Background Context Only

{{SPEC_BODY}}

# EXPLORATION

Read `AGENTS.md` and `GLOSSARY.md` in the repository root first.

# EXECUTION

Follow the TDD discipline in `{{SKILLS_DIR}}/tdd/SKILL.md` (red -> green -> refactor in small vertical slices) and apply the codebase-design principles in `{{SKILLS_DIR}}/codebase-design/SKILL.md`.

1. Write a focused failing test for the required behavior.
2. Implement the minimal clean solution to make it pass.
3. Refactor while keeping tests green; avoid dead code, duplicated logic, and unnecessary abstractions.
4. Review your diff against `{{SKILLS_DIR}}/code-review/SKILL.md`.
5. Run `{{VERIFY_COMMAND}}` and ensure it passes with zero errors and zero warnings.
6. Commit your changes cleanly on `{{INTEGRATION_BRANCH}}`, leave the working tree clean, and output `<promise>COMPLETE</promise>`.
