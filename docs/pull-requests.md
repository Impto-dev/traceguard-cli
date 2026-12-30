# Check pull requests

**This check warns you when a pull request lets AI coding agents do more.** It runs on GitHub, compares the repository before and after the pull request, and says what each changed setting opens.

It is new. It was tested with made-up repositories.

## Set it up

Add this file to your repository as `.github/workflows/traceguard.yml`:

```yaml
name: Agent access
on: pull_request
permissions:
  contents: read
jobs:
  traceguard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 2
          persist-credentials: false
      - uses: Impto-dev/traceguard-cli@v0.5.0
```

`fetch-depth: 2` gives it the code from before the pull request. `@v0.5.0` is the version to use. For the strictest choice, put the full ID of a commit there instead, because that can never be moved.

| Option | What it does |
|---|---|
| `folder` | Checks this folder, such as `apps/web`. The default is the top of the repository. |
| `fail` | Set to `true` to fail the check when agents can do more, or when TraceGuard can't tell if they can. The default only warns. |

Put options under `with:`, below the `uses:` line.

## Read the result

- **The check's summary** lists each changed line and what it opens, with the riskiest first. Sign in to GitHub to see it.
- **Notes** appear on the changed lines in the Files changed tab. GitHub shows up to ten.

It assumes someone who trusts the repository and otherwise gets asked first. Your own settings can allow more or less than that.

If the check can't run, it fails and says what to fix. It never passes without looking.

## What it can't see

- **Risks that were already there.** It reports only what the pull request changes. [Scan the project](start.md) to see the rest.
- **Anyone's own settings.** A teammate's computer can allow more than the repository does.
- **Changes to itself.** A pull request can edit the workflow and remove this check. Look closely at changes in `.github`.
- **Other folders.** It checks one folder. If agent settings change somewhere else, it lists the files but doesn't judge them. Add the step again with another `folder` to check more.
- **Everything a scan misses.** That includes instructions in files such as `CLAUDE.md` and `AGENTS.md`, and what plugins and skills add. [More about the gaps](limits.md)

## What it does on GitHub

- It needs only read access to your code, so it also works for pull requests from forks. It doesn't comment.
- It never runs code from the pull request, and starts none of the servers or hooks it finds.
- It downloads two small packages from npm, with fixed versions. It sends nothing to TraceGuard.
- It copies both versions of the repository to a temporary folder and deletes them afterwards.
- Secret values are hidden. File names, server names and rules are not, and anyone who can see the repository's checks can read them.

Only this check uses the internet or writes files. TraceGuard on your computer still does neither.
