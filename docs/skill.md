# The agent skill

With this skill you can ask Claude Code or Codex "what can my agents access?". It runs a TraceGuard scan, then explains the risks and fixes. It asks before scanning and never edits your settings.

## Before you use it

The agent sees the report, so the company that runs your AI does too. Secret values are hidden, but file paths, server names and permission rules are not. To keep the report on your computer, run `traceguard-cli scan` yourself instead.

A skill is a set of instructions, not a lock. The agent's own permissions still decide what it can do.

## Install it

1. [Install TraceGuard](start.md#1-install-it), so that `traceguard-cli` works in any folder.
2. Copy the folder `skills/audit-agent-access` from this repository to:

| Agent | Folder |
|---|---|
| Claude Code | `~/.claude/skills/audit-agent-access` |
| Codex | `~/.agents/skills/audit-agent-access` |

On Windows, `~` is your user folder, such as `C:\Users\you`.

## Use it

| Agent | Type |
|---|---|
| Claude Code | `/audit-agent-access` |
| Codex | `$audit-agent-access` |

You can also just ask. To be sure the skill is used, type its name.

To remove it, delete the folder you copied.
