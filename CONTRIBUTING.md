# Contributing

Thanks for helping. Fixes, new agents, clearer wording and bug reports are all welcome.

- **Small fix?** Open a pull request straight away.
- **Something bigger**, such as a new agent, risk rule or screen? Open an issue first, so nobody does work that doesn't fit.
- **New here?** Look for issues marked [good first issue](https://github.com/Impto-dev/traceguard-cli/labels/good%20first%20issue).
- **Found a security problem?** Follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## Never share real settings

Don't put real settings, reports, tokens or folder names in an issue, a pull request or a test. Make up an example that shows the same thing. If you do post a secret, cancel it straight away: deleting the post isn't enough.

## Make a change

You need Node 22 or later, and Chrome or Edge for the dashboard tests.

1. Fork the repository, clone your fork and make a branch.
2. Install and check that everything passes before you start:

   ```sh
   npm ci
   npm run check
   ```

3. Make your change, with a test that fails without it.
4. Run `npm run check` again. It runs the type check, build and tests.
5. Open a pull request against `main`. Tests run on Windows, macOS and Linux. For your first one, a maintainer has to start them.

To try your build, run `node dist/cli.js scan --project path/to/a/project`. This reads your real settings, so keep the output to yourself.

## Rules every change must keep

1. **Never show, log or save a secret.** Hide values as you read them, with the helpers in `src/safe.ts`.
2. **Only read.** A scan writes no files and never edits settings.
3. **Never start what a config names.** The only program TraceGuard starts is the default browser.
4. **Stay on this computer.** No network requests, telemetry or fonts from the internet. Only the pull request check in `action` may write temporary files and install its packages, because it runs on GitHub.
5. **Treat settings as hostile.** Put their text on the page as text, never as HTML.
6. **Don't promise safety.** Say "visibility", not "protection". When the answer isn't clear, say "Can't tell".

Keep dependencies few, and explain any new one in your pull request. Use short, plain words for anything people read.

## Where things are

| Folder | What it holds |
|---|---|
| `src/adapters` | One adapter for each agent |
| `src/rules.ts` | The eight risk rules |
| `src/safe.ts`, `src/reader.ts` | Hiding secrets and reading files |
| `src/server.ts`, `src/dashboard` | The local dashboard |
| `src/app.ts`, `src/lifetime.ts`, `scripts/build-app.mjs` | The version you open with a double-click |
| `action.yml`, `action`, `src/pull-request.ts` | The check for pull requests, which runs only on GitHub |
| `test/samples.ts` | The made-up computers used by the tests |
| `docs`, `skills` | The documentation and the audit skill |

## Add another agent

Each agent is one adapter in `src/adapters`.

1. Read the agent's official docs for its config files, their order and its permission rules. Link them in your pull request.
2. Write an `Adapter` (see `src/adapters/types.ts`). It gets a `ScanContext` and returns grants, facts and fixes. Read files only through `ctx.reader`.
3. Hide values as you read them. Raw values must not leave the file that reads them.
4. Add its id in `src/model.ts` and the adapter to the list in `src/scan.ts`. The risk rules and screens then work without changes.
5. Add made-up settings to `test/samples.ts`, the exact access you expect to `test/expected.ts`, and fake secrets to `test/leaks.ts`.

## Make a release

This is for maintainers. Nothing is public until step 5.

1. Run `npm run check:tools`. It goes online and tells you if Claude Code has new tools. Until TraceGuard knows a tool, one use of it turns every "Not seen" into "Can't tell".
2. In a pull request, set the new version in `package.json`, `package-lock.json`, `src/version.ts`, `docs/pull-requests.md` and the bug form. Write what's new in `.github/release-notes.md`, then merge it.
3. On GitHub, open **Actions > Release**, choose **Run workflow** and keep `main`. It runs every check, builds the files, sends the package to npm's waiting area and makes a draft release.
4. Check the draft on the releases page.
5. Approve the package under **Staged Packages** on npmjs.com, then publish the draft.

If you change your mind, reject the package on npm and delete the draft.

## Be kind

Be patient and respectful, and talk about the work, not the person. Maintainers may hide or remove comments that aren't.

## Licence

By sending a change, you agree to share it under the [Apache 2.0 licence](LICENSE).
