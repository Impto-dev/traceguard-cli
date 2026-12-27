# TraceGuard

**See what your AI coding agents can access.**

TraceGuard reads the settings of Claude Code, Codex and Antigravity CLI, then tells you in plain words what they can do without asking you. It is free, open source and runs only on your computer.

![A TraceGuard report on made-up settings](docs/report.png)

<sub>Real screen, made-up settings.</sub>

## Quick start

You need [Node](https://nodejs.org) 22 or later. TraceGuard isn't on npm yet, so build it from here:

```sh
git clone https://github.com/Impto-dev/traceguard-cli
cd traceguard-cli
npm ci
npm run build
```

Then scan a project:

```sh
node dist/cli.js scan --project path/to/your/project
```

It prints a report and opens a dashboard in your browser. Press Ctrl+C to stop.

| Option | What it does |
|---|---|
| `--project <path>` | Chooses the folder to scan. The default is the current folder. |
| `--no-open` | Prints the report only. The default when output isn't a terminal. |
| `--json` | Prints only JSON, with a `schemaVersion`. |

To see what changed since an earlier scan, open **What changed** in the dashboard or use [`compare`](docs/using.md#see-what-changed).

[Using TraceGuard](docs/using.md) covers the report, the fixes and the JSON.

## Use it without a terminal

There is also a version you open with a double-click: pick a project and see the same report. It needs no Node, npm or commands. [Download it](https://github.com/Impto-dev/traceguard-cli/releases/latest) for Windows, macOS or Linux.

- **It isn't signed.** Windows says "Windows protected your PC", and macOS says it can't check the app. Smart App Control on Windows may block it completely. Don't turn off your computer's security to run it.
- **Only Windows was tried on a real computer.** The macOS and Linux versions are new and untested by hand.

[More about this version](docs/app.md)

## Check pull requests

A [GitHub check](docs/pull-requests.md) shows when a pull request lets agents do more, with a note on the changed line. It is new, and needs only read access to your code.

## Ask your agent

The [audit skill](docs/skill.md) lets you ask Claude Code or Codex "what can my agents access?". It asks before scanning, then explains the risks in plain words. The company that runs your AI will see the report, with secret values hidden.

## What it looks for

| Risk | What the agent or its settings allow |
|---|---|
| **High** | Reading secrets, reading untrusted content and sending data out |
| **High** | Running any shell command without asking |
| **High** | Working with approvals and the sandbox both off |
| **High** | A token written directly in an MCP config |
| Medium | A project file that grants access or adds hooks |
| Medium | An MCP server that runs a package without a fixed version |
| Medium | Reading `.env`, SSH keys or cloud credentials |
| Medium | Writing outside the project |

Each finding names the file and line, and suggests a fix. [More about each risk](docs/risks.md)

## Your files and privacy

- **Read-only.** It never changes your settings, and a scan writes no files.
- **Secrets stay hidden.** It shows only a secret's type, file and line. It never opens `.env` files, private keys, cloud credentials or Codex's `auth.json`. It only checks that they exist.
- **Nothing is sent anywhere.** The dashboard answers only this computer, on a random port, with a new key each time.
- **Nothing it finds is run.** It never starts an MCP server, a hook or a command from your settings. The only program it starts is your browser.

[More about privacy](docs/privacy.md)

## What it can't see

TraceGuard gives you visibility. It doesn't block anything, and an empty report doesn't mean there is no risk. It can't see:

- Flags you start an agent with, such as `--dangerously-skip-permissions` or `--yolo`
- Choices made during a session, such as approving one command
- Company settings from the cloud, the Windows registry or device management
- What plugins, skills and connected apps add
- What an MCP server does with its access

[More about the gaps](docs/limits.md), and what "Can't tell" and "best guess" mean.

## Where it works

The tests pass on Windows, macOS and Linux. So far, only Windows has been tried on a real computer.

## Contributing

Pull requests are welcome, from small wording fixes to support for another agent. [CONTRIBUTING.md](CONTRIBUTING.md) shows how to start. Please report security problems [privately](SECURITY.md).

## Licence

[Apache 2.0](LICENSE). The bundled Public Sans font has its own licence, included with it. The double-click version also contains Node and two packages, and shows all their licences.
