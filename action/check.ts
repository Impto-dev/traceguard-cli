// The pull request check. It runs on GitHub, where it uses git and writes to a temporary folder.
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { compare } from '../src/changes.ts'
import { needsLook, note, pullRequestNotes, pullRequestPage } from '../src/pull-request.ts'
import { Reader, type ReadOnlyFs } from '../src/reader.ts'
import { scan } from '../src/scan.ts'

/** Something the person setting this up can fix. Its message is always our own words. */
class Setup extends Error {}
const EVERY = 'Nothing was checked.'
/** The files that TraceGuard reads in a project. The folder in front is where they count. */
const SETTINGS = /^(?:(.*)\/)?(?:\.claude\/settings(?:\.local)?\.json|\.mcp\.json|\.codex\/.+|(?:\.agents?|_agents?)\/(?:mcp_config|hooks)\.json)$/i

/** Returns the exit code. */
export function check(env: Record<string, string | undefined>, out: (line: string) => void): number {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(env.RUNNER_TEMP ?? '', 'traceguard-')))
  try {
    return run(env, out, temp)
  } catch (error) {
    if (!(error instanceof Setup)) throw error
    out(note('error', `${error.message} ${EVERY}`))
    return 1
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

function run(env: Record<string, string | undefined>, out: (line: string) => void, temp: string): number {
  const fail = env.INPUT_FAIL?.trim() || 'false'
  if (fail !== 'true' && fail !== 'false') throw new Setup('The "fail" setting must be true or false.')
  const folder = (env.INPUT_FOLDER ?? '').trim().replaceAll('\\', '/').replace(/^(\.\/)+|\/+$/g, '').replace(/^\.$/, '')
  if (folder.split('/').includes('..') || /^\/|^[a-z]:/i.test(folder)) throw new Setup('The "folder" setting must be a folder inside the repository.')
  // On pull_request_target the checked-out code is the old side, so the check would always say that nothing changed.
  if (env.GITHUB_EVENT_NAME !== 'pull_request') throw new Setup('This check only works in a workflow that runs on pull_request.')
  const workspace = env.GITHUB_WORKSPACE ?? ''

  const git = (args: string[], more: Record<string, string> = {}) => {
    try {
      // Arguments go straight to git, not through a shell.
      return execFileSync('git', ['-c', `safe.directory=${workspace.replaceAll('\\', '/')}`, ...args], { cwd: workspace, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1', ...more } })
    } catch {
      return null
    }
  }
  const id = (name: string) => git(['rev-parse', '--verify', '--quiet', `${name}^{commit}`])?.trim() || null
  if (!id('HEAD')) throw new Setup('The repository is not checked out. Add actions/checkout before this step.')
  // GitHub checks out the pull request already merged into its target. The first parent is the target without it.
  const [old, theirs] = [id('HEAD^1'), id('HEAD^2')]
  if (!old || !theirs) throw new Setup('TraceGuard needs the merged pull request and the commit before it. Give actions/checkout "fetch-depth: 2", and no "ref".')

  const side = (name: string, commit: string) => {
    const home = path.join(temp, name)
    const repo = path.join(home, 'repo')
    // An index of its own leaves the checked-out repository as it is.
    const index = { GIT_INDEX_FILE: path.join(temp, `${name}.index`) }
    fs.mkdirSync(path.join(repo, folder), { recursive: true })
    if (git(['read-tree', commit], index) === null || git(['checkout-index', '--all', '--force', `--prefix=${repo.replaceAll('\\', '/')}/`], index) === null) throw new Setup('Git could not copy the files of this pull request.')
    fs.mkdirSync(path.join(repo, '.git'))
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), '')
    teammate(home, repo)
    const project = path.join(repo, folder)
    const reader = new Reader(inside(temp))
    if (!reader.isFolder(project)) throw new Setup('The "folder" setting must be a folder inside the repository.')
    return scan({ home, project, platform: process.platform, env: {}, system: { claude: path.join(temp, 'none', 'claude'), codex: path.join(temp, 'none', 'codex') }, reader })
  }
  const listed = git(['ls-tree', '-d', '--name-only', 'HEAD', '--', folder || '.'])
  const listedBefore = git(['ls-tree', '-d', '--name-only', old, '--', folder || '.'])
  if (folder !== '' && !listed?.trim() && !listedBefore?.trim()) throw new Setup('The "folder" setting names a folder that is not in the repository.')

  const changes = compare(side('before', old), side('after', 'HEAD'))
  const where = { root: '~/repo', folder }
  const changed = git(['diff', '--name-only', '--no-renames', '-z', old, 'HEAD'])
  if (changed === null) throw new Setup('Git could not list the changed files.')
  const unchecked = changed.split('\0').filter((f) => {
    const match = SETTINGS.exec(f)
    const at = match?.[1] ?? ''
    // Settings above the checked folder count for it too.
    return match !== null && !(at === '' || folder === at || folder.startsWith(`${at}/`))
  })

  const page = pullRequestPage(changes, where, unchecked)
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, page)
  for (const line of pullRequestNotes(changes, where)) out(line)
  if (unchecked.length > 0) out(note('warning', `This pull request also changes agent settings outside the checked folder, in ${unchecked.length} ${unchecked.length === 1 ? 'file' : 'files'}. The check's summary lists them.`))
  if (!needsLook(changes) && unchecked.length === 0) out('TraceGuard found no extra access in this pull request.')
  if (fail === 'true' && (needsLook(changes) || unchecked.length > 0)) {
    out(note('error', 'This pull request needs a look, because agents may be able to do more after it. The check\'s summary says why.'))
    return 1
  }
  return 0
}

/** Someone who trusts the repository and has no special settings, so only the repository makes a difference. */
function teammate(home: string, repo: string) {
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true })
    fs.writeFileSync(path.join(home, file), text)
  }
  const key = repo.replaceAll('\\', '/')
  write('.claude/settings.json', JSON.stringify({ permissions: { defaultMode: 'default' } }, null, 2))
  write('.claude.json', JSON.stringify({ projects: { [key]: { hasTrustDialogAccepted: true } } }))
  write('.codex/config.toml', `[projects.${JSON.stringify(key)}]\ntrust_level = "trusted"\n`)
  write('.gemini/antigravity-cli/settings.json', JSON.stringify({ toolPermission: 'request-review', agentMode: '', trustedWorkspaces: [key] }, null, 2))
}

/** A pull request could link a settings file to something on GitHub's computer, so nothing outside is opened. */
function inside(root: string): ReadOnlyFs {
  const real = (file: string) => {
    const at = fs.realpathSync(file)
    if (at !== root && !at.startsWith(root + path.sep)) throw Object.assign(new Error(), { code: 'EACCES' })
    return at
  }
  return { readFileSync: (p) => fs.readFileSync(real(p)), pieces: () => { throw new Error('The pull request check never reads past sessions.') }, statSync: (p) => fs.statSync(real(p)), realpathSync: real, readdirSync: (p) => fs.readdirSync(real(p)) }
}
