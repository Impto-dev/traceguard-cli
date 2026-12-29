# What it can't see

TraceGuard gives you visibility. It doesn't block anything, and an empty report doesn't mean there is no risk.

It reads settings files, so it can't see:

- Flags you start an agent with, such as `--dangerously-skip-permissions` or `--yolo`
- Choices made during a session, such as approving one command
- Company settings from the cloud, the Windows registry or device management
- What plugins, skills and connected apps add
- What an MCP server does with its access
- What an agent did in the past

It supports Claude Code, Codex and Antigravity CLI only.

## Antigravity CLI

It follows the official docs, and was also tried in the real tool (1.6.4, on Windows only) with made-up settings.

- With no mode set, the start mode depends on your account and computer, so much of the report says "Can't tell".
- Some answers come from trying it, because the docs don't say:
  - With `always-proceed`, `ask` rules are skipped, and its file tools can leave the project even with the sandbox on. `deny` rules still work. Websites and MCP tools weren't tried, so those are a best guess.
  - It asks before reading `.env`.
  - On Windows, it can read and edit the temp folder without asking.
  - `~/folder` and `folder/*` in a path rule did nothing. Use the full folder path.
- The screen where it asks wasn't tried.
- `/permissions` can save rules in files whose format isn't documented. TraceGuard sees which kinds of rule are there, then says "best guess" or "Can't tell".
- The Antigravity app and IDE keep their own rules, which TraceGuard doesn't read.

## "Can't tell"

The settings don't give a clear answer. For example, a file couldn't be read, or the agent decides case by case.

## "Best guess"

No setting says it for certain, so TraceGuard used the agent's usual defaults. Those can differ between versions.

## When agents change

A setting may get a new meaning before TraceGuard knows about it. The rules were last checked against the official docs on 27 December 2026.
