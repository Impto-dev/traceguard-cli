# The risks

TraceGuard has eight rules. Each finding names the setting, its file and line, and a fix. Every fix also says what it won't stop.

## High

### 1. It can read secrets and send them anywhere

The agent can read a secret on this computer and open any website, both without asking. A web page could trick it into sending the secret out.

**What to do:** make it ask before opening websites, or block the secret.

### 2. It can run any command without asking

One bad instruction could change or delete your files. Commands that stay inside the agent's sandbox don't count.

**What to do:** allow only the commands you use often, and let it ask about the rest.

### 3. It never asks and has no sandbox

Approvals and the sandbox are both off, so nothing stops a mistake.

**What to do:** turn one of them back on.

### 4. An MCP server has a secret in its config

A token is written directly in the file. Anyone or anything that can read the file can use it. This is reported even when the server is switched off.

**What to do:** move it to an environment variable if the agent allows that, then make a new token and cancel the old one. It may still be in backups or git history.

## Medium

### 5. Files in the project change what the agent can do

These settings came with the project, not from you. Anyone who can change the project can change them.

**What to do:** check the lines and remove any you don't need. TraceGuard leaves out lines that also limit the agent, because removing those could give it more access.

### 6. An MCP server can change without you noticing

It runs a package without a fixed version, so a bad release could run on your computer straight away.

**What to do:** use a version you have checked. The packages it depends on can still change.

### 7. It can read a secret

The agent can read a `.env` file, SSH keys, or a sign-in for a cloud service or GitHub. You see this only when the file exists.

**What to do:** block it. While any command is allowed, a script could still open it.

### 8. It can change files outside this project

That may include your other projects.

**What to do:** keep its changes inside the project.
