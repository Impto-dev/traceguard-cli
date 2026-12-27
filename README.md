# TraceGuard

**See what your AI coding agents can access.**

TraceGuard reads the settings of Claude Code and Codex, then tells you in plain words what they can do without asking you. It is free, open source and runs only on your computer.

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

The exit code is 0 when the scan finishes, even if it finds something, and 1 when it can't.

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

Each finding names the file and line, and suggests a fix.

## Your files and privacy

- **Read-only.** It never changes your settings, and a scan writes no files.
- **Secrets stay hidden.** It shows only a secret's type, file and line. It never opens `.env` files, private keys, cloud credentials or Codex's `auth.json`. It only checks that they exist.
- **Nothing is sent anywhere.** The dashboard answers only this computer, on a random port, with a new key each time.
- **Nothing it finds is run.** It never starts an MCP server, a hook or a command from your settings. The only program it starts is your browser.

## What it can't see

TraceGuard gives you visibility. It doesn't block anything, and an empty report doesn't mean there is no risk. It can't see:

- Flags you start an agent with, such as `--dangerously-skip-permissions` or `--yolo`
- Choices made during a session, such as approving one command
- Company settings from the cloud, the Windows registry or device management
- What plugins, skills and connected apps add
- What an MCP server does with its access

When it isn't sure, it says "Can't tell". When it relies on an agent's usual defaults, it calls the result a best guess.

Agents change often, so a setting may get a new meaning before TraceGuard knows about it. The rules were last checked against the official docs on 27 December 2026.

## Where it works

The tests pass on Windows, macOS and Linux. So far, only Windows has been tried on a real computer.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to run the tests and add another agent.

## Licence

[Apache 2.0](LICENSE). The bundled Public Sans font has its own licence, included with it.
