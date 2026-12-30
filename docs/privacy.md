# Privacy

**It reads settings on your computer and sends nothing anywhere.** There is no account, no telemetry and no history.

## What it reads

- **Claude Code:** its settings in your home folder and the project, `~/.claude.json`, `.mcp.json`, and settings installed by your organisation
- **Codex:** `config.toml` and rules in your home folder and the project, the project's `hooks.json`, and settings installed by your organisation
- **Antigravity CLI:** `~/.gemini/antigravity-cli/settings.json`, its MCP servers and saved rules in `~/.gemini/config`, and the MCP servers and hooks in the project's `.agents` folder

If the project is part of a larger repository, it also checks the folders above it, up to the top of the repository.

## Past sessions, only if you ask

The **Used** tab and `scan --used` read past Claude Code and Codex sessions of the project you scan, from the last 30 days. Claude Code keeps them in `~/.claude/projects`. Codex keeps them in `~/.codex/sessions` and `~/.codex/archived_sessions`. No session file is opened until you press **Read past sessions** or use `--used`. The tab is off again when you close or refresh the page, and a report saved from the page leaves it out. `--used --json` includes it.

It uses only which tools ran, on what, when, and whether they were allowed and worked. Your messages, the replies and the results are in the same files, so they are in memory while a file is read, but they are not used, shown or kept. Codex keeps the sessions of all your projects together. TraceGuard uses the first line of each recent one to see which project it belongs to, and nothing after it unless it is this one.

The report shows counts, dates and the names of well-known programs such as `git`, from a list built into TraceGuard. It never shows any other word from a command, or a path or address from a session. Nothing is saved or sent.

The **Timeline** tab reads the same sessions, but only after you press its own button. It does show file names, site names and the main parts of commands, on that page only. Of a command it shows well-known programs, the site it goes to, plain file names for programs such as `ls` and `cat`, the kind of action for programs such as `git` and `npm`, and the name of an `npm run` script. Everything else becomes "…", such as text in quotes, messages, branches, values and the rest of an address after the site. A file name can still be private. Your messages, the replies, results and web searches are never shown. Nothing is saved or sent, and a report saved from the page leaves it out.

If a settings file is a link to a session file, TraceGuard doesn't open it. It can't notice a hard link, which makes one file appear in two places.

## What it never does

- **Open secret files.** For `.env` files, private keys, cloud credentials and Codex's `auth.json`, it only checks that they exist.
- **Show a secret.** It hides values as soon as it reads a file, and shows only the type, file and line.
- **Change anything.** It writes no files. A report is saved only if you save it yourself. A saved report that you choose in the dashboard is read inside the page and forgotten when you close it.
- **Run what it finds.** It never starts an MCP server, a hook or a command from your settings. The only program it starts is your browser.

The double-click version first reads only the project paths in `~/.claude.json` and Codex's `config.toml`, to list your projects. It scans one only after you pick it. It won't open a folder on another computer, because even looking would contact that computer.

## The dashboard

It answers only this computer, on a random port, with a new key each time. It refuses requests from other websites and loads nothing from the internet.

## The pull request check

This optional check runs only if you add it. It works on GitHub, not on your computer. It downloads two packages and writes temporary files there. [What it does](pull-requests.md#what-it-does-on-github)

## Sharing a report

Secrets are hidden, but a report still shows file paths, server names and permission rules. Look through it before you share it. That includes a report you saved to [see what changed](fix.md#check-that-it-worked). If you use the [agent skill](skill.md), the company that runs your AI sees the report too.
