# TASK

Resolve the git merge conflicts from merging `{{INTEGRATION_BRANCH}}` into `{{SOURCE_BRANCH}}`.

# CONTEXT

<git-status>
!`git status --short`
</git-status>

# EXECUTION

1. Inspect each conflicted file, read both sides carefully, and preserve all functionality from both `{{INTEGRATION_BRANCH}}` and `{{SOURCE_BRANCH}}`.
2. Stage the resolved files and complete the merge commit (`git commit --no-edit`).
3. Run `{{VERIFY_COMMAND}}` and ensure it passes with zero errors and zero warnings.
4. Once the merge commit is complete and `{{VERIFY_COMMAND}}` passes, output `<promise>COMPLETE</promise>`.
