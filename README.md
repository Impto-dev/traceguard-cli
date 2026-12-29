# TraceGuard

**See what your AI coding agents can do without asking you.**

TraceGuard reads the settings of Claude Code, Codex and Antigravity CLI and explains them in plain words, with a fix you can copy for each risk. It is free, open source and runs only on your computer.

![A TraceGuard report on made-up settings](docs/report.png)

<sub>Real screen, made-up settings.</sub>

- **It only reads.** It never changes your settings.
- **Nothing is sent anywhere.** No account, no telemetry.
- **Secret values stay hidden.** It never opens `.env` files or private keys. It only checks that they exist.
- **It doesn't block anything.** It shows you what is allowed. An empty report doesn't mean there is no risk.

## Quick start

You need [Git](https://git-scm.com) and [Node](https://nodejs.org) 22 or later. Run these one at a time:

```sh
git clone https://github.com/Impto-dev/traceguard-cli
cd traceguard-cli
npm ci
npm run build
npm link
```

Then scan a project where you use an agent:

```sh
traceguard-cli scan --project path/to/your/project
```

It prints a report and opens it in your browser. Press Ctrl+C to stop.

If `npm link` fails, stay in this folder and type `node dist/cli.js` instead of `traceguard-cli`. TraceGuard isn't on npm yet, so don't use `npx`. [More help](docs/start.md#if-something-goes-wrong)

**Don't want a terminal?** [Download the version you open with a double-click](docs/app.md) for Windows, macOS or Linux. It isn't signed, so your computer will warn you, and it may be blocked.

## What to read next

| You want to | Read |
|---|---|
| Know what the report means | [Understand your report](docs/report.md) |
| Fix something | [Fix a risk](docs/fix.md) |
| Know more about your agent | [Claude Code](docs/claude-code.md) · [Codex](docs/codex.md) · [Antigravity CLI](docs/antigravity.md) |
| Check pull requests on GitHub | [Check pull requests](docs/pull-requests.md) |
| Use it with your team | [For teams](docs/teams.md) |
| Let your agent run the scan | [The agent skill](docs/skill.md) |
| Know what it reads | [Privacy](docs/privacy.md) |
| Ask something else | [Common questions](docs/questions.md) |

## What it looks for

| Risk | What the agent or its settings allow |
|---|---|
| **High** | Reading secrets and opening any website, which together can leak a key |
| **High** | Running any command without asking |
| **High** | Working with approvals and the sandbox both off |
| **High** | A token written directly in an MCP config |
| Medium | A project file that grants access or adds hooks |
| Medium | An MCP server that runs a package without a fixed version |
| Medium | Reading `.env`, SSH keys or cloud credentials |
| Medium | Writing outside the project |

## What it can't see

- Flags you start an agent with, such as `--dangerously-skip-permissions` or `--yolo`
- Choices made during a session, such as approving one command
- Company settings from the cloud, the Windows registry or device management
- What plugins, skills and connected apps add
- What an MCP server does with its access

[All the gaps](docs/limits.md)

## Where it works

The tests pass on Windows, macOS and Linux. So far, only Windows has been tried by hand on a real computer.

## Contributing

Pull requests are welcome, from small wording fixes to support for another agent. [CONTRIBUTING.md](CONTRIBUTING.md) shows how to start. Please report security problems [privately](SECURITY.md).

## Licence

[Apache 2.0](LICENSE). The bundled Public Sans font has its own licence, included with it. The double-click version also contains Node and two packages, and shows all their licences.
