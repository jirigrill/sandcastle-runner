# TASK

Implement GitHub ticket #{{TASK_ID}}: {{ISSUE_TITLE}} (part of Spec #{{SPEC_NUMBER}}: {{SPEC_TITLE}}).

Work on branch `{{SOURCE_BRANCH}}` (target integration branch: `{{TARGET_BRANCH}}`).
ONLY WORK ON TICKET #{{TASK_ID}}. Do not implement future tickets.

## Context Pointers

- Read `AGENTS.md` and `GLOSSARY.md` in the repository root first.
- Follow the TDD discipline in `{{SKILLS_DIR}}/tdd/SKILL.md` (red -> green -> refactor in small vertical slices).
- Parent Spec (#{{SPEC_NUMBER}}): {{SPEC_URL}} (full text included in `# CONTEXT` below — do not re-fetch via `gh` or `curl`)
- Ticket (#{{TASK_ID}}): {{ISSUE_URL}} (full text included below — do not re-fetch via `gh` or `curl`)

## Ticket #{{TASK_ID}} Description & Acceptance Criteria

{{ISSUE_BODY}}
{{FEEDBACK_BLOCK}}
# CONTEXT

## Parent Spec (#{{SPEC_NUMBER}}: {{SPEC_TITLE}}) — Background Context Only

Read this for shared architectural decisions, domain terminology, and cross-ticket boundaries. **Do NOT implement other tickets from this spec** — only implement Ticket #{{TASK_ID}}.

{{SPEC_BODY}}

Here are the last 10 commits on this branch:

<recent-commits>
!`git log -n 10 --format="%H%n%ad%n%B---" --date=short`
</recent-commits>

# EXPLORATION

Explore the relevant files in the repository before writing code. Pay close attention to existing contracts, domain vocabulary in `GLOSSARY.md`, and existing tests.

# EXECUTION

If a `Fix Round Rules` / `Feedback from previous round` section is present above (Round >= 2), you are in a **fix round**:
- Fix ONLY the reported defects with the smallest possible diff.
- Do NOT add unrequested new abstractions, subsystems, or refactors outside the reported defects.

Otherwise (Round 1), use Red-Green-Refactor (TDD):

0. DESIGN: Read `{{SKILLS_DIR}}/codebase-design/SKILL.md` (and `DEEPENING.md` if touching I/O seams; skip `DESIGN-IT-TWICE.md`) and apply its deep-module, clean-seam, and deletion-test principles when shaping new or modified module interfaces (avoid shallow pass-through wrappers and leaked state in callers).
1. RED: write one failing test for observable external behavior.
2. GREEN: write the minimal implementation to make it pass.
3. REPEAT until every Acceptance Criterion of ticket #{{TASK_ID}} is satisfied.
4. REFACTOR while keeping tests green — aim for the smallest, cleanest diff that fully satisfies every Acceptance Criterion (no dead code, no duplicated logic, no premature or unused abstractions).

Before committing Round 1, run a quick pre-flight self-check on your diff:
- **Generators & tests:** If you added property-based tests, verify structure-aware generators actually hit non-trivial branches (not only vacuous/empty cases).
- **External I/O boundaries:** Trace rollovers, non-2xx/404 responses, timeouts, aborts, and response body cancellation/consumption so no sockets or promises leak.
- **Lifecycle & teardown:** Check that every timer, interval, abort controller, and event listener is torn down cleanly on transitions, retries, and dispose/unmount.
- **Boundary & AC check:** Re-read every Acceptance Criterion and verify edge/error inputs and zero out-of-scope edits.

# FEEDBACK LOOPS

Before committing, run `{{VERIFY_COMMAND}}` (and `pnpm test:e2e` if this ticket introduces or updates Playwright E2E tests) and ensure it passes with zero errors and zero warnings.

# COMMIT

Make clean git commit(s) on `{{SOURCE_BRANCH}}`. Your final commit message must:

1. Reference `#{{TASK_ID}}` and `#{{SPEC_NUMBER}}`
2. Summarize the key decisions and files changed

Leave the working tree completely clean (`git status` empty). Do not close the GitHub issue — the orchestrator handles merging and PR lifecycle.

Once all acceptance criteria are implemented, `{{VERIFY_COMMAND}}` passes, and all changes are committed, output `<promise>COMPLETE</promise>`.

# FINAL RULES

ONLY WORK ON TICKET #{{TASK_ID}}.
