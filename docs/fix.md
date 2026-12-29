# Fix a risk

**Start with "run any command".** While an agent can run any command without asking, blocking single files doesn't fully work, because a script can still open them.

TraceGuard never edits your files. You copy a fix, change the file yourself, and scan again.

## The order that works

1. **Commands and sandbox** (risks 2 and 3)
2. **Websites** (risk 1)
3. **Written-out tokens** (risk 4)
4. **Files with secrets** (risk 7), then the rest

Make one fix at a time and choose **Scan again** in between. Some fixes change the same lines.

## Example

These made-up Claude Code settings give two High risks:

<!-- example: before -->
```json
{
  "permissions": {
    "defaultMode": "default",
    "allow": ["Bash(*)", "WebFetch"]
  }
}
```

After the fixes, the same scan finds nothing risky:

<!-- example: after -->
```json
{
  "permissions": {
    "defaultMode": "default",
    "allow": ["Bash(git status)", "Bash(npm test)", "WebFetch(domain:docs.example.com)"],
    "deny": ["Read(.env)", "Read(.env.*)"]
  }
}
```

The agent still works. It asks before running most other commands or opening other sites. Use your own commands and sites in place of these.

This doesn't make it safe. `npm test` runs whatever the project's tests contain, for example. Every fix in the report says what it won't stop.

## Where the files are

The report names the file and the line. `~` means your user folder, such as `C:\Users\you` on Windows. Folders that start with a dot may be hidden in your file manager.

Keep a copy of a settings file before you change it. If the next scan says "Could not read", the file has a typing mistake, often a missing comma.

## Check that it worked

Choose **Scan again**. The risk should be gone.

To see exactly what changed, save a report **before** you start. In the browser, open **What changed** and choose **Save this report**. Later, scan the same project, open that tab and choose the saved file.

You can do the same in a terminal. Keep the file outside the project, so it isn't shared by accident:

```sh
traceguard-cli scan --json --project path/to/your/project > before.json
```

Make your changes, then:

```sh
traceguard-cli compare before.json --project path/to/your/project
```

It lists new risks, then what each agent can do more or less than before. `+` marks a setting that is new and `-` marks one that is gone.

- **"TraceGuard can't tell if it gives more access"** can appear after you block a file while any command is still allowed. Fix the commands first.
- A setting that may only have been overruled is not marked.
- Save a new report after you update TraceGuard. Versions can read the same setting differently.
- It can't see changes inside a hidden value.
- The exit code is 0 even when access grew.

## The eight risks

### High

#### 1. It can read secrets and send them anywhere

The agent can read a secret on this computer and open any website, both without asking. A web page could trick it into sending the secret out.

**What to do:** make it ask before opening websites, or block the secret.

#### 2. It can run any command without asking

One bad instruction could change or delete your files. Commands that stay inside the agent's sandbox don't count.

**What to do:** allow only the commands you use often, and let it ask about the rest.

#### 3. It never asks and has no sandbox

Approvals and the sandbox are both off, so nothing stops a mistake.

**What to do:** turn one of them back on.

#### 4. An MCP server has a secret in its config

A token is written directly in the file. Anyone or anything that can read the file can use it. This is reported even when the server is switched off.

**What to do:** move it to an environment variable if the agent allows that, then make a new token and cancel the old one. It may still be in backups or git history.

### Medium

#### 5. Files in the project change what the agent can do

These settings came with the project, not from you. Anyone who can change the project can change them.

**What to do:** check the lines and remove any you don't need. TraceGuard leaves out lines that also limit the agent, because removing those could give it more access.

#### 6. An MCP server can change without you noticing

It runs a package without a fixed version, so a bad release could run on your computer straight away.

**What to do:** use a version you have checked. The packages it depends on can still change.

#### 7. It can read a secret

The agent can read a `.env` file, SSH keys, or a sign-in for a cloud service or GitHub. You see this only when the file exists.

**What to do:** block it, after you have dealt with risk 2.

#### 8. It can change files outside this project

That may include your other projects.

**What to do:** keep its changes inside the project.
