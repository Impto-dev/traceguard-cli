# Claude Code

TraceGuard reads Claude Code's settings files and combines them the way Claude Code does. A rule that blocks always wins, then one that asks, then one that allows.

## What it reads

| File | What it is |
|---|---|
| `~/.claude/settings.json` | Your own settings, for every project |
| `.claude/settings.json` | Settings shared with the project |
| `.claude/settings.local.json` | Your own settings for this project |
| `.mcp.json` | MCP servers shared with the project |
| `~/.claude.json` | Only which folders you trust, and your MCP servers |
| Company files on this computer | `managed-settings.json`, the `managed-settings.d` folder and `managed-mcp.json` |

If you set `CLAUDE_CONFIG_DIR`, it looks there instead of `~/.claude`.

## What you may see, and why

- **Lots of "Can't tell".** No `defaultMode` is set. New versions then start in auto mode, where a background check decides. Older versions ask. Set `"defaultMode": "default"` inside `"permissions"` if you want it to ask.
- **"Claude Code can read .env".** It can read the folder you start it in without asking. Add `"Read(.env)"` and `"Read(.env.*)"` to `"deny"`.
- **"Can't tell" for a file you blocked.** Its file tools are blocked, but any command is allowed, and a script could still open the file. Limit the commands first.
- **"Claude Code ignores ..."** Path rules only work as `Read(...)` and `Edit(...)`.
- **"Asks first" for a project's MCP server.** Claude Code asks before it connects to a server that came with the project.
- **PowerShell rules.** On Windows, Claude Code can also use PowerShell, which has its own rules. TraceGuard shows the looser answer.

Settings from a project you haven't trusted yet can't allow anything, so they aren't counted as access.

## What it can't see

- Flags such as `--dangerously-skip-permissions`
- Choices made during a session, such as switching mode or approving one action
- Company settings sent from claude.ai, the Windows registry or a macOS profile
- What plugins, skills and claude.ai connectors add

Inside Claude Code, `/permissions` shows the rules in use now. The rules here were last checked against [the official docs](https://code.claude.com/docs/en/permissions) on 27 December 2026.

Next: [Fix a risk](fix.md) · [What it can't see](limits.md)
