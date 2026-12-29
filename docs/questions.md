# Common questions

## Is it safe to run?

It only reads settings files, and starts nothing except your browser. The code is public, so you can check. [Privacy](privacy.md) lists every kind of file it reads.

## Does it send anything anywhere?

No. There is no account and no telemetry. Two things do use the internet, and neither runs in a normal scan: installing, updating or building it, and the optional [pull request check](pull-requests.md), which runs on GitHub. If you use the [agent skill](skill.md), your AI company sees the report.

## Does it stop my agent from doing something?

No. It shows you what the settings allow. You decide what to change, and the agent enforces its own settings.

## It says "Nothing risky". Am I safe?

Not necessarily. It means nothing risky was found in the settings it could read. See [what it can't see](limits.md).

## Why does it still show Medium risks after I fixed the High ones?

Some are how the agent normally works. [What is normal](report.md#what-is-normal) helps you decide.

## Can I hide a risk I have accepted?

No, not yet.

## Which npm package is yours?

`@traceguard/cli`. One called only `traceguard-cli` isn't ours.

## Why does my computer warn me about the download?

The files aren't signed, because signing costs money. [How to check your download](app.md#check-your-download). You can also [install it from npm](start.md) or [build it yourself](start.md#build-it-yourself).

## Does it work with Cursor, Copilot or other agents?

No. It covers Claude Code, Codex and Antigravity CLI. [Adding another agent](../CONTRIBUTING.md#add-another-agent) is a good way to help.

## Does it cost anything?

It is free and open source, under the [Apache 2.0 licence](../LICENSE).

## Can I post my report to get help?

Please don't. Secret values are hidden, but it shows your folder names, servers and rules. Make up an example instead.
