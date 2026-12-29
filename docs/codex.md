# Codex

Codex works differently from the others. Commands usually run without asking, but inside a **sandbox** that limits what they can touch. So most of the report is about how wide that sandbox is.

## What it reads

| File | What it is |
|---|---|
| `~/.codex/config.toml` | Your own settings, and which projects you trust |
| `.codex/config.toml` | The project's settings. They count only if you trust the project. |
| `rules` folders | Command rules, in both places |
| `.codex/hooks.json` | The project's hooks. Your own `hooks.json` isn't read. |
| Company files on this computer | `managed_config.toml`, `requirements.toml` and, on macOS and Linux, a shared `config.toml` |

If you set `CODEX_HOME`, it looks there instead of `~/.codex`. It never opens `auth.json`.

## What you may see, and why

- **"Codex can read ~/.ssh" with `workspace-write`.** This sandbox limits what commands can change, not what they can read.
- **The fix swaps `sandbox_mode` for a profile.** Only the newer permission profiles can block single folders.
- **Lots of "Can't tell".** No sandbox is set, and Codex picks one when you first open the folder.
- **"Can't tell" for an MCP server.** Codex decides for each tool, using what the server says about it.
- **"Blocked" when you set it never to ask.** With `approval_policy = "never"`, Codex refuses anything the sandbox doesn't allow.

This example keeps Codex working inside the project and stops sandboxed commands from opening those secrets:

<!-- example: codex -->
```toml
default_permissions = "safer"
approval_policy = "on-request"

[permissions.safer]
extends = ":workspace"

[permissions.safer.filesystem]
"~/.ssh" = "deny"
"~/.aws" = "deny"

[permissions.safer.filesystem.":workspace_roots"]
"**/.env*" = "deny"
```

A command you approve to run outside the sandbox can still open them. On Windows, the `unelevated` sandbox can't fully block single files, so TraceGuard says "Can't tell".

## What it can't see

- Flags such as `--yolo`, `--sandbox` or `--profile`
- Choices made during a session, such as approving one command
- Settings your organisation sends from the cloud or through device management
- A second AI answering requests in the Codex desktop app
- What plugins, skills and connected apps add

The rules here were last checked against the official docs on 27 December 2026.

Next: [Fix a risk](fix.md) · [What it can't see](limits.md)
