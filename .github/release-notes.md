<!-- Notes for 0.5.0. Change this line and "What's new" with every new version. -->
See what Claude Code, Codex and Antigravity CLI can do on your computer, in plain words. Pick a project and read the report. It never changes your settings and sends nothing anywhere.

## What's new

- **The Used tab now covers Codex too.** It compares what Codex can do without asking with what it did in this project in the last 30 days. In a terminal: `scan --used`
- **For Codex, expect clear answers about web search and MCP servers.** Its command rules and file reads often say "Can't tell", because its sessions don't always show which commands ran. [What the answers mean](https://github.com/Impto-dev/traceguard-cli/blob/v{version}/docs/report.md#see-what-was-used)
- **It's still off until you ask, and nothing is saved or sent.** Codex keeps the sessions of all your projects together, so TraceGuard uses the first line of each recent one to find this project's. [What it reads](https://github.com/Impto-dev/traceguard-cli/blob/v{version}/docs/privacy.md#past-sessions-only-if-you-ask)
- **An MCP tool that isn't in Codex's `enabled_tools` list now shows as blocked.**

Codex packs older sessions, and reading those needs Node 22.15 or later. The downloads below include a Node that can.

Run it with Node 22 or later: `npx @traceguard/cli scan --project path/to/your/project`

## Download the app

You don't need a terminal, Node or npm for these.

| System | File |
|---|---|
| Windows (Intel or AMD) | `TraceGuard.exe` |
| macOS (Apple chip) | `TraceGuard-mac.zip` |
| Linux (64-bit Intel or AMD) | `TraceGuard-linux.tar.gz` |

[How to open it, and how to stop it](https://github.com/Impto-dev/traceguard-cli/blob/v{version}/docs/app.md)

## Before you open it

- **It isn't signed, so your computer will warn you.** Windows says "Windows protected your PC", and macOS says it can't check the app. Smart App Control on Windows may block it completely. Don't turn off your computer's security to run it. You can use the npm version instead.
- **The macOS and Linux files haven't been opened by hand.** They start and scan in automatic tests. If you try one, please [say how it went](https://github.com/Impto-dev/traceguard-cli/issues).

## What it can't do

It gives you visibility and doesn't block anything. Some things are out of its sight, and the report lists them. [What it can't see](https://github.com/Impto-dev/traceguard-cli/blob/v{version}/docs/limits.md)

## Check your download

SHA-256 of each file:
