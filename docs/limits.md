# What it can't see

**TraceGuard gives you visibility. It doesn't block anything, and an empty report doesn't mean there is no risk.**

It reads settings files, so it can't see:

- Flags you start an agent with, such as `--dangerously-skip-permissions` or `--yolo`
- Choices made during a session, such as approving one command
- Company settings from the cloud, the Windows registry or device management
- What plugins, skills and connected apps add
- What an MCP server does with its access
- Instructions in files such as `CLAUDE.md` and `AGENTS.md`
- What an agent did in the past, unless you let it [read past Claude Code or Codex sessions](report.md#see-what-was-used)

## Which agents

Claude Code, Codex and Antigravity CLI only. It says nothing about any other agent you use. Each has its own gaps: [Claude Code](claude-code.md#what-it-cant-see) · [Codex](codex.md#what-it-cant-see) · [Antigravity CLI](antigravity.md#what-it-cant-see)

## Which computers

The tests pass on Windows, macOS and Linux. Only Windows has been tried by hand on a real computer.

## It can be wrong

- **"Can't tell"** means the settings don't give a clear answer.
- **"Best guess"** means no setting says it for certain, so TraceGuard used the agent's usual defaults.
- **Agents change.** A setting may get a new meaning before TraceGuard knows about it. Each agent's page says when its rules were last checked.

Found a wrong answer? [Open an issue](https://github.com/Impto-dev/traceguard-cli/issues/new/choose) with a made-up example.
