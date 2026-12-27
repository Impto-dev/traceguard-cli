# What it can't see

TraceGuard gives you visibility. It doesn't block anything, and an empty report doesn't mean there is no risk.

It reads settings files, so it can't see:

- Flags you start an agent with, such as `--dangerously-skip-permissions` or `--yolo`
- Choices made during a session, such as approving one command
- Company settings from the cloud, the Windows registry or device management
- What plugins, skills and connected apps add
- What an MCP server does with its access
- What an agent did in the past

It supports Claude Code and Codex only.

## "Can't tell"

The settings don't give a clear answer. For example, a file couldn't be read, or the agent decides case by case.

## "Best guess"

No setting says it for certain, so TraceGuard used the agent's usual defaults. Those can differ between versions.

## When agents change

A setting may get a new meaning before TraceGuard knows about it. The rules were last checked against the official docs on 27 December 2026.
