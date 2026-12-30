# Start here

You will have a report in a few minutes. TraceGuard only reads settings: it changes nothing and sends nothing.

**Don't want a terminal?** Use [the version you open with a double-click](app.md).

## 1. Install it

You need [Node](https://nodejs.org) 22 or later.

```sh
npm install -g @traceguard/cli
```

Now you can type `traceguard-cli` in any folder. Check that it works:

```sh
traceguard-cli --version
```

**Just want to try it?** `npx @traceguard/cli scan` runs it without installing.

**Check the name.** Our package is `@traceguard/cli`. One called only `traceguard-cli` isn't ours.

## 2. Scan a project

Use the path of a project where you use an AI agent:

```sh
traceguard-cli scan --project path/to/your/project
```

It prints a report, then opens the same results in your browser. Press Ctrl+C in the terminal to stop.

| Option | What it does |
|---|---|
| `--project <path>` | Chooses the folder to scan. The default is the current folder. |
| `--no-open` | Prints the report only. The default when output isn't a terminal. |
| `--json` | Prints only [JSON](report.md#use-the-json). |
| `--used` | Also shows [what Claude Code and Codex used](report.md#see-what-was-used) in past sessions. Doesn't open your browser. |

## 3. Read it

The top sentence is the most serious thing it found. [Understand your report](report.md) explains the rest, and [Fix a risk](fix.md) says what to change first.

## If something goes wrong

| What you see | What to do |
|---|---|
| `traceguard-cli` isn't found, or the install fails | Use `npx @traceguard/cli` instead of `traceguard-cli` |
| PowerShell says "running scripts is disabled on this system" | Use Command Prompt instead. You don't need to change that setting. |
| "TraceGuard can't scan that project" | The folder doesn't exist or can't be opened. Check the path, and put quotes around it if it has spaces. |
| "The commands are scan and compare" | Put `--project` before the path |
| "No agents found" | It found no settings for Claude Code, Codex or Antigravity CLI. The report lists where it looked. |

Still stuck? [Open an issue](https://github.com/Impto-dev/traceguard-cli/issues/new/choose), but never paste your real report or settings.

## Update or remove it

To update, run the install line again. To remove it, run `npm uninstall -g @traceguard/cli`.

## Build it yourself

You also need [Git](https://git-scm.com). Run these one at a time:

```sh
git clone https://github.com/Impto-dev/traceguard-cli
cd traceguard-cli
npm ci
npm run build
npm link
```

If `npm link` fails, stay in this folder and type `node dist/cli.js` instead of `traceguard-cli`. To remove it, run `npm unlink -g @traceguard/cli`, then delete the folder.
