# For teams

**Two things work for a team today:** a check that warns when a pull request lets agents do more, and a scan each person runs on their own computer. There is no shared dashboard, and nobody can see a teammate's report unless they share it.

## Set it up

1. **Add the [pull request check](pull-requests.md).** It only warns at first. Set `fail` to `true` once you trust it.
2. **Ask each person to [scan](start.md) the projects they work on.** Their own settings can allow far more than the repository does, and the check can't see those.
3. **Agree on the settings you share.** `.claude/settings.json`, `.mcp.json` and `.codex/config.toml` apply to everyone who trusts the project. Keep them short, and fix the versions of MCP servers.
4. **Have someone review changes to them.** On GitHub, a [CODEOWNERS file](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners) can ask the right person. Include `.github`, because a pull request can remove the check itself.

## What each one sees

| | Pull request check | Scan on a computer |
|---|---|---|
| Settings in the repository | Yes | Yes |
| Each person's own settings | No | Yes, only theirs |
| Company settings in a file on the computer | No | Yes |
| Company settings from the cloud | No | No |
| Risks that were already there | No, only what changes | Yes |

## What it won't do

- Set or enforce rules for everyone. Your agent's own company settings are the place for that, such as [Claude Code's managed settings](https://code.claude.com/docs/en/server-managed-settings).
- Watch what agents do.
- Tell you who has scanned.

A passing check means a pull request adds no access that TraceGuard can see. It doesn't mean your team is safe.

## Before anyone shares a report

Secret values are hidden, but file paths, server names and rules are not. Look through it first, and share it somewhere private. [More about privacy](privacy.md#sharing-a-report)
