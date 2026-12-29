# Antigravity CLI

TraceGuard follows the official docs, and was also tried with the real tool (1.6.4, on Windows only) with made-up settings. The docs leave some gaps, so more of this report is a best guess.

## What it reads

| File | What it is |
|---|---|
| `~/.gemini/antigravity-cli/settings.json` | Your settings and rules |
| `~/.gemini/config` | Your MCP servers, and rules saved by `/permissions` |
| `.agents` in the project | The project's MCP servers and hooks |

The Antigravity app and IDE keep their own rules, which TraceGuard doesn't read.

## What you may see, and why

- **Lots of "Can't tell".** With no mode set, the start mode depends on your account and computer.
- **`always-proceed` skips your `ask` rules.** Only `deny` rules still work. Its file tools can also leave the project, even with the sandbox on. This was tried with commands and files. For websites and MCP tools it is a best guess.
- **A path rule that does nothing.** `~/folder` and `folder/*` had no effect when tried. Use the full folder path.
- **The Windows temp folder is open.** It can read and edit files there without asking.
- **"Asks first" for `.env`.** It asked when tried, even inside the project.
- **"More rules are saved in a file whose format isn't documented".** TraceGuard sees which kinds of rule are there, then says "best guess" or "Can't tell".

## What it can't see

- Flags such as `--dangerously-skip-permissions` or `--mode`
- Choices made during a session, such as switching mode or approving one action
- Whether auto mode and the sandbox are available on your account and computer
- Company settings, plugins and remote agents

The screen where it asks you wasn't tried. The real tool was last tried on 29 December 2026.

Next: [Fix a risk](fix.md) · [What it can't see](limits.md)
