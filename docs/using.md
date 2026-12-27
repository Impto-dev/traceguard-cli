# Using TraceGuard

## Install

You need [Node](https://nodejs.org) 22 or later. TraceGuard isn't on npm yet, so don't use `npx traceguard-cli` or `npm install traceguard-cli`. Build it from the repository:

```sh
git clone https://github.com/Impto-dev/traceguard-cli
cd traceguard-cli
npm ci
npm run build
```

You can now run it with `node dist/cli.js`. To use `traceguard-cli` from any folder, also run `npm link` here. The rest of these pages assume you did.

To remove the command, run `npm unlink -g traceguard-cli`.

## Scan a project

```sh
traceguard-cli scan --project path/to/your/project
```

This prints a report, then opens the same results in your browser. Press Ctrl+C to stop.

| Option | What it does |
|---|---|
| `--project <path>` | Chooses the folder to scan. The default is the current folder. |
| `--no-open` | Prints the report only. The default when output isn't a terminal. |
| `--json` | Prints only JSON. |

The exit code is 0 when the scan finishes, even if it finds something, and 1 when it can't.

## Read the report

**Report** starts with the most serious risks. Pick a red phrase to see its fix. Everything else is listed below it, with the reason, the file and the line.

**All access** lists everything TraceGuard could work out, with one column for each agent:

| Word | Meaning |
|---|---|
| Allowed | It can do this without asking you |
| Asks first | You get a question each time |
| Blocked | A setting stops it |
| Can't tell | The settings don't give a clear answer |
| Not connected | This agent doesn't have that MCP server |

Red marks access that is part of a risk. Select any answer to see the settings behind it.

The report in your terminal starts with the risks too. If anything isn't clear, **Can't tell** lists it under the reason.

## Use a fix

TraceGuard never edits your files. Copy the fix, change the file yourself, then choose **Scan again**. Some fixes touch the same lines, so make one at a time.

## See what changed

In the dashboard, open **What changed** and choose **Save this report**. Your browser saves a file. Later, open the same project, choose that file there, and see what each agent can do more or less than before. The file is read inside the page and never sent anywhere.

You can do the same in a terminal. First save a report. Keep it outside the project, so it isn't shared by accident:

```sh
traceguard-cli scan --json --project path/to/your/project > before.json
```

Later, compare it with your settings now:

```sh
traceguard-cli compare before.json --project path/to/your/project
```

It lists new risks, then what each agent can do more or less than before. `+` marks a setting that is new and `-` marks one that is gone. A setting that may only have been overruled is not marked. If either report says "Can't tell", so does the comparison.

- Update TraceGuard first and save a new report, because versions can read the same setting differently.
- It can't see changes inside a hidden value.
- TraceGuard never saves a report by itself. The exit code is 0 even when access grew.

## Use the JSON

```sh
traceguard-cli scan --json --project path/to/your/project
```

| Field | What it holds |
|---|---|
| `schemaVersion` | The version of this format, now 1 |
| `agents` | Each agent, and whether it was found |
| `headline` | The main sentence, or `null` when nothing is risky |
| `findings` | Each risk, with its level, reason, sources and fix |
| `grants` | Everything each agent can reach, with the decision and its sources |
| `problems` | Files that couldn't be read or understood |
| `cannotSee` | What a scan can never see |

Secret values are hidden here too. File paths, server names and rules are not, so look before you share it.
