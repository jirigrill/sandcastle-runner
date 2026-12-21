# TASK

Fix the blocking issues reported by the independent Verifier in round {{VERIFY_ROUND}}/{{MAX_VERIFY_ROUNDS}} on branch `{{INTEGRATION_BRANCH}}`.

## Verifier Summary

{{REVIEW_SUMMARY}}

## Blocking Issues to Fix

{{ISSUES_LIST}}

# FIX ROUND RULES

1. Fix ONLY the reported blocking issues with the smallest possible diff.
2. Do NOT introduce unrequested refactors, abstractions, or out-of-scope edits.
3. Add or update targeted tests to prove each fix.
4. Run `{{VERIFY_COMMAND}}` and confirm it passes with zero errors and zero warnings.
5. Commit your fix cleanly on `{{INTEGRATION_BRANCH}}` and leave `git status` empty.
