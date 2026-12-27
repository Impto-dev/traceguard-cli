# TraceGuard

See what your AI coding agents can access.

TraceGuard reads the settings of Claude Code and Codex, and tells you in plain words what they can do without asking you. It is free, open source, and runs only on your computer.

![A TraceGuard report on made-up settings](docs/report.png)

*Made-up settings, real screen.*

## Try it

TraceGuard isn't on npm yet. You need Node 22 or later.

```
git clone https://github.com/Impto-dev/traceguard-cli
cd traceguard-cli
npm ci
npm run build
node dist/cli.js scan --project <your project>
```

It prints a report and opens a dashboard. Press Ctrl+C to stop.

| Option | What it does |
|---|---|
| `--no-open` | Prints the report only. The default when output isn't a terminal. |
| `--json` | Prints only JSON, with a `schemaVersion`. |
| `--project <path>` | The folder to scan. The default is the current folder. |

The exit code is 0 when the scan finishes, even if it finds something, and 1 when it can't.

## What it looks for

High risk:

1. It can read secrets, read untrusted content and send data out
2. Any shell command runs without asking
3. Approvals and the sandbox are both off
4. A token is written directly in an MCP config

Medium risk:

5. A file in the project grants access or adds hooks
6. An MCP server runs a package without a fixed version
7. It can read `.env`, SSH keys or cloud credentials
8. It can write outside the project

Each one names the file and line, and suggests a fix.

## What it does with your files

- It only reads. It never changes your settings, and a scan writes no files.
- It never shows a secret, only its type, file and line.
- It never opens `.env` files, private keys, cloud credentials or Codex's `auth.json`. It only checks that they exist.
- It never starts an MCP server, a hook or any command it finds. The only program it starts is your browser.
- It sends nothing anywhere. The dashboard answers only this computer, on a random port, with a key for each session.

## What it can't see

TraceGuard gives you visibility. It doesn't block anything, and an empty report doesn't mean there is no risk.

- Flags you start an agent with, such as `--dangerously-skip-permissions` or `--yolo`
- Choices made during a session, such as approving one command
- Company settings sent from the cloud, the Windows registry or device management
- What plugins, skills and connected apps add
- What an MCP server does with its access

When it isn't sure, it says "Can't tell". When no setting says something but the agent's usual defaults do, it says so and calls it a best guess. Agents change often, so a setting may have a new meaning before TraceGuard knows about it. The rules were last checked against the official docs on 27 December 2026.

## Where it works

It is built for Windows, macOS and Linux, but has only been run on Windows so far. macOS and Linux are untested until the CI in this repo has run on them.

## Add another agent

Each agent is one adapter in `src/adapters`.

1. Read the agent's official docs for its config files, their order and its permission rules.
2. Write an `Adapter` (see `src/adapters/types.ts`). It gets a `ScanContext` and returns grants, facts and fixes. Read files only through `ctx.reader`.
3. Hide values as you read them, with the helpers in `src/safe.ts`. Raw values must not leave the file that reads them.
4. Add its id in `src/model.ts` and the adapter to the list in `src/scan.ts`. The risk rules and screens then work without changes.
5. Add made-up settings to `test/samples.ts`, the exact access you expect to `test/expected.ts`, and fake secrets to `test/leaks.ts`.

## Work on it

`npm run check` runs the type check, build and tests. The dashboard tests need Chrome or Edge. Tests only use made-up settings in temporary folders.

## Licence

[Apache 2.0](LICENSE). The bundled Public Sans font has its own licence, included with it.
