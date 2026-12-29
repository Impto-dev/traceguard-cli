# Use it without a terminal

This version is one file. Double-click it, pick a project and see the same report as the command line version. You don't need Node, npm or any commands.

**[Download it from GitHub](https://github.com/Impto-dev/traceguard-cli/releases/latest).** Get it only from there, or [build it yourself](#build-it).

![The start screen, with made-up projects](start.png)

## Open it

| System | File | How to open it |
|---|---|---|
| Windows | `TraceGuard.exe` | Double-click it |
| macOS, Apple chip | `TraceGuard-mac.zip` | Unpack it, then double-click TraceGuard |
| Linux, 64-bit Intel or AMD | `TraceGuard-linux.tar.gz` | Unpack it, then run TraceGuard. Some file managers won't start programs with a double-click. |

It opens in your usual browser. Nothing is installed.

**Only Windows has been tried on a real computer.** There is no version for Macs with an Intel chip, or for ARM versions of Windows and Linux.

## The warning you will see

The files aren't signed, because signing costs money. Your computer can't tell who made them, so it warns you.

- **Windows** says "Windows protected your PC". If you trust where the file came from, choose **More info**, then **Run anyway**. If Smart App Control is on, Windows may block the file, and there is no way to allow just this one.
- **macOS** says Apple can't check the app for malicious software. If you trust where it came from, open System Settings, then Privacy & Security, and choose **Open Anyway**.

Don't turn off your computer's security to run TraceGuard. If it is blocked, use the [command line version](start.md) instead.

### Check your download

This shows whether your file is the one we published. It doesn't prove that the file is safe.

Run the line for your system in the folder with the file:

| System | Command |
|---|---|
| Windows, in PowerShell | `Get-FileHash TraceGuard.exe` |
| macOS | `shasum -a 256 TraceGuard-mac.zip` |
| Linux | `sha256sum TraceGuard-linux.tar.gz` |

Compare the long code with the one under "Check your download" on the [release page](https://github.com/Impto-dev/traceguard-cli/releases/latest). Capital letters don't matter. If they differ, don't open the file.

## Pick a project

The start screen lists the projects that Claude Code and Codex already know. Type to find one, or paste the path of any folder on this computer. TraceGuard scans a project only after you pick it. **Back to projects**, or your browser's Back button, returns to the list.

A project isn't listed if its path looks like it holds a secret. You can still paste its path.

## See what changed

Open **What changed** and choose **Save this report**. Your browser saves a file. Later, pick the same project, choose that file there, and see what each agent can do more or less than before. TraceGuard keeps no copy, so keep the file somewhere private. [How to read your report](report.md)

## Stop it

Choose **Quit**, or close its last tab. It stops a few seconds later. Refreshing the page or leaving the tab in the background doesn't stop it.

If the browser crashes or puts the tab to sleep and you then close it, TraceGuard can't tell. It then stops by itself after 8 hours. Opening it twice starts two copies, and each stops with its own tabs.

## Build it

You need Node 22 or later.

```sh
git clone https://github.com/Impto-dev/traceguard-cli
cd traceguard-cli
npm ci
npm run build:app
```

The file is in the `release` folder. The build downloads one fixed version of Node from nodejs.org and checks its fingerprint. That is the only part that uses the internet: the finished file never does.

## What is inside

A copy of Node, TraceGuard, its page and font, and two small packages that read settings files. The **Licences** link on the start screen shows all their licences.
