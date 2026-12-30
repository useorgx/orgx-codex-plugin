---
name: cross-review
description: Have Claude Code automatically review what Codex writes in this repository, or review once. Use when the person asks to turn cross-review on or off, to have Claude or Opus review their work, or to connect Codex and Claude Code.
---

# Cross-review

Codex writes. When it finishes a change, Claude Code reviews it, read-only, and its problems come straight back to be fixed. Nobody copies anything. It needs no OrgX account.

Run these in the person's repository, outside the sandbox, because they write to the home folder and use the network. `<plugin>` is the folder two levels above this file:

- Turn it on: `node "<plugin>/scripts/cross-review/cli.mjs" on --writer codex`
- Turn it off: `node "<plugin>/scripts/cross-review/cli.mjs" off`
- See whether it is on: `node "<plugin>/scripts/cross-review/cli.mjs" status`
- Review once, now: `node "<plugin>/scripts/cross-review/cli.mjs" review --reviewer claude`

**Turning it on.** If the person named a model, add `--model <name>` spelled the way Claude Code spells it ("Opus" is `opus`). If they named a number of reviews, add `--rounds <1 to 5>`. Otherwise add nothing. Then tell them what it printed in two or three short sentences, and keep any step it leaves for them. If Claude Code is not installed, offer to install it with the command shown and wait for a yes. They sign in themselves with `claude auth login`; never do it for them.

**Reviewing once.** Allow up to 15 minutes. Add `--ask "<what they wanted, in their words>"` when you know it, and `--base main` to cover the whole branch. Show what it found, check each problem against the code, and fix nothing until they say so. "Not reviewed" is not a pass: say so, and say why.
