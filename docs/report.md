# Understand your report

**Read the top sentence first.** It is the most serious thing TraceGuard found. Then deal with anything marked High. The rest can wait.

![A report on made-up settings](report.png)

<sub>Real screen, made-up settings.</sub>

## What is normal

Some risks can show up even with careful settings.

- **High** means one mistake or one bad web page could do real damage. Fix these.
- **Medium** is often just how the agent works. For example, Claude Code can read a `.env` file in the project you open, and Codex's `workspace-write` sandbox lets it read your SSH keys. Decide if you mind.
- **"Nothing risky in the settings TraceGuard could read"** is good news about those settings. It doesn't prove you are safe. See [what it can't see](limits.md).

## The words

| Word | Meaning |
|---|---|
| Allowed | It can do this without asking you |
| Asks first | You get a question each time |
| Blocked | A setting stops it |
| Can't tell | The settings don't give a clear answer. For example, a file couldn't be read, or the agent decides case by case. |
| Not connected | This agent doesn't have that MCP server |
| Best guess | No setting says it for certain, so TraceGuard used the agent's usual defaults. Those can differ between versions. |

**"Can't tell" isn't a pass.** A report can say "Nothing risky" and still list things under "Can't tell". Check those yourself.

## The tabs

- **Report** starts with the most serious risks. Pick a red phrase to see its fix. Everything else is listed below, with the reason, the file and the line.
- **All access** lists everything TraceGuard could work out, with one column for each agent. Red marks access that is part of a risk. Select any answer to see the settings behind it.
- **What changed** compares this scan with a report you saved earlier. [How to use it](fix.md#check-that-it-worked)
- **Used** compares what your agent can do with what it did in past Claude Code and Codex sessions. It stays off until you turn it on. [How to use it](#see-what-was-used)
- **Timeline** shows what an agent did in each past session, with what stands out first. It has its own switch, and stays off until you turn it on. [How to use it](#see-what-happened-in-a-session)

The report in your terminal has the same risks. It also lists every "Can't tell", grouped by reason.

## See what was used

Open the **Used** tab and press **Read past sessions**. In a terminal, use:

```sh
traceguard-cli scan --used
```

This compares what Claude Code and Codex can do without asking with what they did in this project in the last 30 days. It doesn't work for Antigravity CLI yet. [What it reads](privacy.md#past-sessions-only-if-you-ask)

| Answer | What it means |
|---|---|
| **Not seen** | No session it read shows this. Where changing one setting makes the agent ask or stop next time, it shows how. |
| **Used** | How many times, and when it was last used. If any command is allowed but only a few well-known programs ran, it suggests allowing just those, unless that could allow something new. |
| **Can't tell** | A command or a skill could have done this without naming it, it ran in the background, the call failed or has no clear answer, a search could have looked there, part of a session couldn't be read or understood, or there are no sessions. |

**"Not seen" doesn't mean unused.** It leaves out sessions you started in another folder, even one inside the project, sessions that were deleted, and commands run by a skill you started yourself by typing its name. Codex often runs commands from code it wrote earlier, and then the session doesn't show them all. So its command rules often say "Can't tell", while web search and MCP servers get a clear answer. Sessions in Codex's older format always give "Can't tell". Both agents can also change how they save sessions, and TraceGuard can't notice every change. It counts what it can't understand, tells you, and then says "Can't tell" instead of "Not seen".

## See what happened in a session

Open the **Timeline** tab and press **Show past sessions**. It works for Claude Code and Codex, and shows the 20 newest sessions of this project from the last 30 days. It is only on the page, not in a terminal.

| It stands out when the agent | What to know |
|---|---|
| Opened a secret file, also with a simple command such as `cat .env` | Red if it went online afterwards. TraceGuard can't see what was sent. |
| Changed a file outside the project | Only edits made with its own tools. A command can change files without naming them. |
| Was refused something | By you, or by your settings. |

Everything else is below, by kind. "Nothing stands out" doesn't mean nothing happened: some commands aren't named in the session, and the page says so when it knows.

**This tab shows file names and the main parts of commands**, such as `git commit -m …`. The rest is left out, because it could hold a secret. A file name can still be private, so look before you share a screenshot. [What it reads](privacy.md#past-sessions-only-if-you-ask)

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

It also has `tool`, `scannedAt` and `project`.

The exit code is 0 when the scan finishes, even if it finds something, and 1 when it can't. Secret values are hidden here too. File paths, server names and rules are not, so look before you share it.
