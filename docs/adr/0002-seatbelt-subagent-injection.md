---
status: accepted
---

# Inject Subagent Definitions into Seatbelt's Private `$HOME/.config/opencode/agents/`

In `subagents` mode, OpenCode needs custom `builder.md` and `verifier-N.md` agent definitions with per-agent model pinning and permissions (`edit: deny` on verifiers, `shellOnly` + `allowWeb` on builder). Writing `.opencode/agents/*.md` into the target repository risks failing `git status` in `DeterministicGate` or leaking harness files into PR commits, and `@ai-hero/sandcastle`'s `seatbelt()` isolates `$HOME` so host `~/.config/opencode/agents/` is hidden. We instead materialize the generated Markdown files in an ephemeral `0700` host temp directory, mount it read-only into Seatbelt, and copy it into `"$HOME/.config/opencode/agents/"` during `sandbox.onSandboxReady` (matching our existing `auth-export.json` pattern).

## Considered Options

- **Write `.opencode/agents/*.md` into the repo worktree and `.git/info/exclude`:** Fragile if interrupted or if a tool stages ignored paths; mutates the target repo's `.git` metadata.
- **Inline `agents` in `OPENCODE_CONFIG_CONTENT`:** Zero filesystem footprint, but unverified against installed OpenCode v2's `OPENCODE_CONFIG_CONTENT` schema; kept as an alternative if the prototype shows `$HOME/.config/opencode/agents/` has any discovery caveat.

## Consequences

- Zero files are ever written into the target git repository.
- Verified on throwaway branch `prototype/seatbelt-resume-and-subagents` (`342bd4e`): `opencode run --auto --standalone --archived` discovered both `builder.md` and `verifier-1.md` from `"$HOME/.config/opencode/agents/"`, stripped `edit` completely from `verifier-1`'s tool list, and left `.opencode/` absent from `git status`.
- Note: `branchStrategy: { type: "head" }` writes `.sandcastle/logs/<branch>.log` inside the target repo, so `DeterministicGate` cleanliness checks must exclude `.sandcastle/` (e.g., `git status --porcelain -- ':!.sandcastle'`).
