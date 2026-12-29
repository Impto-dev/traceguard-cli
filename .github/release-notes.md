<!-- Notes for 0.3.4. Change this line and "What's new" with every new version. -->
See what Claude Code, Codex and Antigravity CLI can do on your computer, in plain words. Pick a project and read the report. It never changes your settings and sends nothing anywhere.

## What's new

- **The pull request check has a new name:** "TraceGuard agent access check". GitHub Marketplace needs a name nobody else has.

If you already use the check, nothing changes: the `uses:` line and the options are the same. Everything else is the same as in 0.3.3.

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
