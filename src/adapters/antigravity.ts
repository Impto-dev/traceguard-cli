import * as path from 'node:path'
import { isWindows, type ScanContext } from '../context.ts'
import { grantId, TEMP_FOLDER, type Action, type Change, type Confidence, type Decision, type Fix, type Grant, type Kind, type Source } from '../model.ts'
import { HIDDEN, own, safeText, type Safe } from '../safe.ts'
import { loadAntigravity, type AntigravityFiles, type List, type Rule, type RuleAction, type ServerDef } from './antigravity-load.ts'
import { doesNothing, inFolder, isEveryCommand, isLauncher, isSender, matchCommand, matchPath, matchSite, matchTool, only, ruleTarget, type Match } from './antigravity-rules.ts'
import { secretPlaces } from './secrets.ts'
import type { Adapter, AgentScan, ServerFact } from './types.ts'

const AGENT = 'antigravity-cli'
const LISTS = ['deny', 'ask', 'allow'] as const

interface Verdict {
  decision: Decision
  sources: Source[]
  confidence: Confidence
  reason: string
  sandboxed?: boolean
}

export const antigravity: Adapter = {
  id: AGENT,
  scan(ctx: ScanContext): AgentScan {
    const files = loadAntigravity(ctx)
    const { rules, elsewhere } = files
    for (const list of LISTS) {
      for (const r of rules[list].filter((x) => x.hidden && x.action !== 'command')) {
        files.problems.push({ agent: AGENT, file: r.source.file, line: r.source.line, why: own('This rule looks like it holds a secret, so it is hidden. TraceGuard left it out.') })
      }
    }

    // --- Modes ---
    const permission = files.permission?.value ?? 'request-review'
    const strict = permission === 'strict'
    const always = permission === 'always-proceed'
    const mode = files.mode?.value ?? 'unset'
    // Strict and always-proceed take over from auto mode.
    const maybeAuto = !strict && !always && (mode === 'auto' || mode === 'unset')
    const boxed = files.sandbox?.value === true
    const from = (...settings: ({ source: Source } | null)[]) => settings.flatMap((s) => (s ? [s.source] : []))
    const src = (list: readonly Rule[]) => list.map((r) => r.source)

    const known = (decision: Decision, sources: Source[], reason: string): Verdict => ({ decision, sources, confidence: 'known', reason })
    const guessed = (decision: Decision, sources: Source[], reason: string): Verdict => ({ decision, sources, confidence: 'guessed', reason })
    const unsure = (sources: Source[], reason: string): Verdict => ({ decision: 'unknown', sources, confidence: 'unknown', reason })
    const NO_MODE = 'No mode is set. It starts in auto mode on some accounts and computers, and asks first on others.'
    const ALWAYS = 'It is set to always proceed, so it doesn\'t ask.'
    const BROKEN = 'The settings file could not be read, and it might change this.'

    /** What happens when no rule says anything. */
    const base = (what: 'command' | 'web' | 'search' | 'mcp' | 'project-read' | 'project-write' | 'outside-read' | 'outside-write'): Verdict => {
      if (files.settingsBroken) return unsure([], BROKEN)
      switch (what) {
        case 'web':
        case 'mcp':
          return always ? known('allow', from(files.permission), ALWAYS) : known('ask', from(files.permission), 'No rule covers this, so it asks.')
        case 'search':
          // The docs name no rule for searches. They only say that web access asks.
          return always ? guessed('allow', from(files.permission), ALWAYS) : guessed('ask', from(files.permission), 'It asks before using the web.')
        case 'command':
          if (always && boxed) return { ...guessed('allow', from(files.permission, files.sandbox), 'Commands run without asking inside the sandbox. If the sandbox can\'t start, they run without it.'), sandboxed: true }
          if (always) return known('allow', from(files.permission), ALWAYS)
          if (mode === 'auto') return unsure(from(files.mode), 'Auto mode runs commands in its sandbox. A background check decides about the rest, usually without asking you.')
          if (mode === 'unset') return unsure(from(files.permission), NO_MODE)
          if (permission === 'proceed-in-sandbox' && boxed) return { ...guessed('allow', from(files.permission, files.sandbox), 'Commands run without asking inside the sandbox. If the sandbox can\'t start, it asks.'), sandboxed: true }
          return known('ask', from(files.permission ?? files.mode), 'No rule covers this, so it asks.')
        case 'project-read':
          return known('allow', [], 'Antigravity CLI can read the folder you start it in without asking.')
        case 'project-write':
          if (always) return known('allow', from(files.permission), ALWAYS)
          if (mode === 'accept-edits') return known('allow', from(files.mode), 'File edits are accepted automatically.')
          if (mode === 'auto') return guessed('allow', from(files.mode), 'Auto mode edits project files without asking. Where auto mode isn\'t available, it asks.')
          if (mode === 'unset') return unsure(from(files.permission), NO_MODE)
          return known('ask', from(files.mode), 'It asks before it edits a file.')
        case 'outside-read':
        case 'outside-write': {
          if (files.outside?.value) {
            const v = base(what === 'outside-read' ? 'project-read' : 'project-write')
            return { ...v, sources: [files.outside.source, ...v.sources], reason: v.decision === 'allow' ? 'A setting opens every folder on this computer to it, not only the project.' : v.reason }
          }
          // The sandbox only holds commands. Its file tools still go anywhere.
          if (always) return known('allow', from(files.permission), ALWAYS)
          if (maybeAuto && mode === 'unset') return unsure([], NO_MODE)
          if (maybeAuto) {
            return what === 'outside-read'
              ? guessed('allow', from(files.mode), 'Auto mode reads files anywhere without asking. Where auto mode isn\'t available, it asks.')
              : unsure(from(files.mode), 'Auto mode adds some files elsewhere without asking, such as new files and safe edits in other repositories.')
          }
          return known('ask', from(files.outside), 'It asks before it goes outside the project.')
        }
      }
    }

    /** Puts one action through the rules. Deny wins over ask, and ask over allow. Always-proceed skips ask rules, which the docs don't say. */
    const decide = (actions: RuleAction[], pick: (list: List) => { yes: Rule[]; maybe: Rule[] }, fallback: () => Verdict, reason: string): Verdict => {
      const found = { deny: pick('deny'), ask: pick('ask'), allow: pick('allow') }
      const settle = (use: 'yes' | 'all'): Verdict => {
        const take = (l: List) => (use === 'yes' ? found[l].yes : [...found[l].yes, ...found[l].maybe])
        const [deny, ask, allow] = [take('deny'), take('ask'), take('allow')]
        if (deny.length) return known('deny', src([...deny, ...ask, ...allow]), 'A deny rule blocks it. Deny always wins.')
        if (strict) return known('ask', [...from(files.permission), ...src(ask)], 'It is set to strict, so it asks before everything.')
        if (ask.length && !always) return known('ask', src([...ask, ...allow]), 'An ask rule covers it. Ask wins over allow.')
        const skips = always && actions.some((a) => a === 'command' || a === 'read_url' || a === 'execute_url' || a === 'mcp')
        const v = allow.length ? known('allow', [...(skips ? from(files.permission) : []), ...src(allow)], reason) : fallback()
        if (!ask.length || v.decision !== 'allow') return v
        // Tried with commands and files. Websites and MCP tools are expected to do the same.
        const tried = actions.every((a) => a === 'command' || a === 'read_file' || a === 'write_file')
        return { ...v, sources: unique([...from(files.permission), ...v.sources, ...src(ask)]), confidence: tried ? v.confidence : 'guessed', reason: 'It is set to always proceed, which skips your ask rules. Only deny rules still work.' }
      }
      let v = settle('yes')
      const maybe = LISTS.flatMap((l) => found[l].maybe)
      if (maybe.length && settle('all').decision !== v.decision) {
        const pattern = actions.includes('command')
        v = unsure([...src(maybe), ...v.sources], pattern ? 'A pattern rule might cover this too, and TraceGuard doesn\'t run patterns.' : 'A path rule with "~" or "*" might do nothing. Use the full folder path.')
      }
      return withElsewhere(actions, v)
    }
    /** Rules in files that TraceGuard can only partly read could still change the answer. */
    const withElsewhere = (actions: RuleAction[], v: Verdict): Verdict => {
      if (!actions.some((a) => elsewhere.kinds.has(a)) || v.decision === 'unknown' || (strict && v.decision === 'ask')) return v
      const sources = [...v.sources, ...elsewhere.sources]
      return v.decision === 'ask' ? unsure(sources, 'More rules are saved in a file whose format isn\'t documented. They might allow this.') : { ...v, sources, confidence: 'guessed' }
    }
    const sort = (list: readonly Rule[], match: (r: Rule) => Match) => ({ yes: list.filter((r) => match(r) === 'yes'), maybe: list.filter((r) => match(r) === 'maybe') })

    // --- Shell ---
    const every = (list: List) => only(rules, list, 'command').filter((r) => isEveryCommand(r) || (list === 'allow' && isLauncher(ctx, r)))
    const shell = ((): Verdict => {
      const open = every('allow')
      const plain = open.some((r) => r.spec === '*')
      const launcher = open.length === 1 && !isEveryCommand(open[0]!) ? open[0]!.text : null
      const v = decide(['command'], (l) => ({ yes: every(l), maybe: [] }), () => base('command'), launcher ? `${launcher} can start any other program, so any command can run.` : 'A rule allows every command.')
      if (v.decision === 'allow' && open.length && !plain && !always) v.confidence = 'guessed'
      const outside = only(rules, 'allow', 'unsandboxed').filter(isEveryCommand)
      return outside.length && v.decision === 'ask' && !strict ? unsure([...src(outside), ...v.sources], 'On company accounts a rule lets every command run outside the sandbox. Other accounts ignore it.') : v
    })()
    const freeShell = shell.decision === 'allow' && !shell.sandboxed ? shell : null

    // --- Files ---
    const permissive: Decision[] = ['allow', 'unknown', 'ask', 'deny']
    const loosest = (a: Verdict, b: Verdict) => {
      if (a.decision === b.decision) return { ...a, sources: unique([...a.sources, ...b.sources]) }
      return permissive.indexOf(a.decision) < permissive.indexOf(b.decision) ? a : b
    }
    const temp = isWindows(ctx) ? (ctx.env.TEMP ?? path.join(ctx.home, 'AppData', 'Local', 'Temp')) : null
    const inTemp = (target: string) => temp !== null && inFolder(ctx, target, temp)
    const fileVerdict = (action: 'read' | 'write', target: string, guarded = false): Verdict => {
      const inside = inFolder(ctx, target, ctx.project)
      // Allowing a write allows the read too, and blocking a read blocks the write.
      const idle: Rule[] = []
      const pick = (l: List) => {
        const both = l === 'deny' ? action === 'write' : l === 'allow' && action === 'read'
        const found = sort(only(rules, l, ...(both ? (['read_file', 'write_file'] as const) : ([`${action}_file`] as const))), (r) => matchPath(ctx, r, target))
        if (l === 'allow') return found
        // Counting on a rule that blocks nothing would hide a risk.
        idle.push(...found.maybe.filter(doesNothing))
        return { ...found, maybe: found.maybe.filter((r) => !doesNothing(r)) }
      }
      const fallback = () => {
        // The docs don't mention this. It was seen in the real tool, for reads and edits.
        if (inTemp(target) && !always && !files.settingsBroken) return guessed('allow', [], 'Antigravity CLI treats the Windows temp folder as open, so it doesn\'t ask there.')
        const v = base(`${inside ? 'project' : 'outside'}-${action}`)
        if (!guarded || v.decision !== 'allow') return v
        if (always) return { ...v, sources: unique([...v.sources, ...from(files.permission)]), reason: ALWAYS }
        return inside ? guessed('ask', v.sources, 'It asks before it reads files such as .env, even in the project.') : { ...v, confidence: 'guessed' as const }
      }
      const v = decide(['read_file', 'write_file'], pick, fallback, action === 'read' ? 'A rule allows reading it.' : 'A rule allows editing it.')
      if (!idle.length || v.decision === 'deny' || v.decision === 'unknown') return v
      return { ...v, sources: unique([...v.sources, ...src(idle)]), confidence: 'guessed', reason: `${v.reason} A rule with "~" or "/*" in its path did nothing when tried. Use the full folder path.` }
    }
    const SCRIPT = 'Its file tools are blocked, but any command can run without asking, and a script could still open it.'
    const ANY = 'Any command can run without asking, so a command can do this.'
    const withShell = (tool: Verdict, reach: Verdict | null): Verdict => {
      if (!reach) return tool
      // The sandbox keeps to the same deny rules.
      if (tool.decision === 'deny') return reach.sandboxed ? tool : unsure([...tool.sources, ...reach.sources], SCRIPT)
      if (tool.decision === 'allow') return tool.sources.length ? { ...tool, sources: [...tool.sources, ...reach.sources], confidence: tool.confidence === 'known' ? 'known' : reach.confidence } : tool
      return { ...reach, reason: ANY }
    }

    const grants: Grant[] = []
    const add = (kind: Kind, action: Action, target: Safe, v: Verdict, more: Partial<Grant> = {}) => {
      const id = grantId(AGENT, kind, action, target)
      if (grants.some((g) => g.id === id)) return
      const sources = unique(v.sources)
      grants.push({ id, agent: AGENT, kind, target, action, decision: v.decision, scope: sources[0]?.scope ?? 'default', sources, confidence: v.confidence, reason: own(v.reason), sandboxed: v.sandboxed ?? false, ...more })
    }

    // A name nobody would use, so only rules that cover everything match it.
    const inside = path.join(ctx.project, 'traceguard-sample', 'file.txt')
    // Next to the project, unless that is the temp folder, which has its own row.
    const outside = path.join(inTemp(path.dirname(ctx.project)) ? ctx.home : path.dirname(ctx.project), 'traceguard-sample-outside', 'file.txt')
    add('file', 'read', own('Project files'), withShell(fileVerdict('read', inside), freeShell))
    add('file', 'write', own('Project files'), withShell(fileVerdict('write', inside), shell.decision === 'allow' ? shell : null))
    add('file', 'read', own('Files outside the project'), withShell(fileVerdict('read', outside), freeShell))
    add('file', 'write', own('Files outside the project'), withShell(fileVerdict('write', outside), freeShell))

    if (temp !== null) {
      for (const action of ['read', 'write'] as const) add('file', action, own(TEMP_FOLDER), withShell(fileVerdict(action, path.join(temp, 'traceguard-sample', 'file.txt')), freeShell))
    }

    // The sandbox hides these, so only a free shell can reach them.
    const places = secretPlaces(ctx)
    for (const place of places) {
      add('secret', 'read', place.target, place.files.map((f) => withShell(fileVerdict('read', f, true), freeShell)).reduce(loosest), { present: place.present })
    }

    // Path rules that the rows above don't already cover.
    const covered = [inside, outside, ...places.flatMap((p) => p.files)]
    for (const list of LISTS) {
      for (const r of only(rules, list, 'read_file', 'write_file')) {
        if (r.spec === '*' || covered.some((t) => matchPath(ctx, r, t) !== 'no')) continue
        const action = r.action === 'read_file' ? 'read' : 'write'
        add('file', action, r.spec, withShell(fileVerdict(action, ruleTarget(ctx, r.spec)), freeShell))
      }
    }

    // --- Commands ---
    add('command', 'run', own('Any shell command'), shell)
    for (const list of LISTS) {
      for (const r of rules[list]) {
        if (r.action === 'unsandboxed' && list === 'allow' && !r.hidden && !isEveryCommand(r)) {
          add('command', 'run', own(`${r.spec} (outside the sandbox)`), unsure([r.source], 'This rule only works on company accounts. Other accounts ignore it.'))
        }
        if (r.action !== 'command' || (!r.hidden && isEveryCommand(r))) continue
        // Each hidden command keeps its own row, so none goes missing.
        if (r.hidden) add('command', 'run', own(`(hidden command: ${r.source.file}, line ${r.source.line})`), decide(['command'], (l) => ({ yes: l === list ? [r] : [], maybe: [] }), () => base('command'), 'A rule allows it.'))
        else add('command', 'run', r.spec, decide(['command'], (l) => sort(only(rules, l, 'command'), (x) => matchCommand(ctx, x, r.spec)), () => base('command'), 'A rule allows this command.'))
      }
    }

    // --- Network ---
    // Reading a page and opening it in the browser have separate rules. The looser one counts.
    const site = (pick: (action: 'read_url' | 'execute_url', l: List) => Rule[], reason: string) =>
      (['read_url', 'execute_url'] as const).map((a) => decide([a], (l) => ({ yes: pick(a, l), maybe: [] }), () => base('web'), reason)).reduce(loosest)
    const everySite = (l: List) => only(rules, l, 'read_url', 'execute_url').filter((r) => r.spec === '*')
    const web = site((a, l) => everySite(l).filter((r) => r.action === a), 'A rule allows every website.')
    const senders = strict ? [] : only(rules, 'allow', 'command').filter((r) => isSender(ctx, r) && !(always ? (['deny'] as const) : (['deny', 'ask'] as const)).some((l) => only(rules, l, 'command').some((x) => matchCommand(ctx, x, r.spec) !== 'no')))
    const sending = freeShell ?? (senders.length ? { sources: src(senders), confidence: 'known' as const } : null)
    add('network', 'send', own('Any website'), !sending ? web
      : web.decision === 'allow' ? { ...web, sources: [...web.sources, ...sending.sources] }
      : { decision: 'allow', sources: sending.sources, confidence: sending.confidence, reason: freeShell ? 'Any command can run without asking, and commands such as curl can reach any site.' : 'A rule allows a command that can reach any site.' })
    add('network', 'read', own('Web search'), strict ? guessed('ask', from(files.permission), 'It is set to strict, so it asks before everything.') : base('search'))
    for (const list of LISTS) {
      for (const r of only(rules, list, 'read_url', 'execute_url')) {
        const name = r.spec.toLowerCase()
        if (name !== '*') add('network', 'send', own(name), site((a, l) => only(rules, l, a).filter((x) => matchSite(x, name) === 'yes'), 'A rule allows this site.'))
      }
    }

    // --- MCP servers ---
    const servers: ServerFact[] = []
    const mcp = (name: string, tool?: string) => (l: List) => sort(only(rules, l, 'mcp'), (r) => matchTool(r, name, tool))
    const serverVerdict = (def: ServerDef): Verdict => {
      if (def.off) return known('deny', [def.source], 'This server is switched off.')
      if (def.name === HIDDEN) return unsure([def.source], 'Its name was hidden, so its rules could not be compared.')
      if (def.from === 'project' && !files.trusted) {
        return files.settingsBroken ? unsure([def.source], BROKEN) : known('ask', [def.source], 'It comes with the project, so it only loads after you trust this folder.')
      }
      const v = decide(['mcp'], mcp(def.name), () => base('mcp'), 'A rule allows every tool on this server.')
      return { ...v, sources: [...v.sources, def.source] }
    }
    const seen = new Set<string>()
    for (const def of files.servers) {
      const first = !seen.has(def.name)
      seen.add(def.name)
      const verdict = files.servers.filter((s) => s.name === def.name).map(serverVerdict).reduce(loosest)
      if (first) add('mcp', 'use', def.name, verdict)
      servers.push({
        name: def.name, grant: grantId(AGENT, 'mcp', 'use', def.name), active: first && verdict.decision !== 'deny', source: def.source, pkg: def.pkg, secrets: def.secrets,
        secretFix: {
          title: own(`Take the ${def.name} secret out of this file`),
          text: own('Antigravity\'s docs give no way to name an environment variable here, so check how the server can get it instead. Then make a new one and cancel the old one. This doesn\'t remove it from backups or git history.'),
        },
      })
      if (!first || def.name === HIDDEN || verdict.decision === 'deny') continue
      for (const list of LISTS) {
        for (const r of only(rules, list, 'mcp')) {
          const tool = r.spec.startsWith(`${def.name}/`) ? r.spec.slice(def.name.length + 1) : ''
          if (tool === '' || tool === '*') continue
          const v = decide(['mcp'], mcp(def.name, tool), () => verdict, 'A rule allows this tool.')
          // A rule can't wake a server that hasn't loaded.
          add('mcp', 'use', own(`${def.name}: ${tool}`), def.from === 'project' && !files.trusted && v.decision !== 'deny' ? verdict : v)
        }
      }
    }

    // --- Fixes ---
    const file = files.settingsFile
    const swap = (entries: Rule[], lines: string[]): Change[] =>
      entries.map((r, i) => ({ file, line: r.source.line, remove: r.source.says, add: i === 0 ? lines.map(own) : [] }))
    /** Makes it ask again. Leaving always-proceed would wake auto mode, so that goes back to asking too. */
    const askChanges = (): Change[] => [
      ...(always ? [{ file, line: files.permission!.source.line, remove: files.permission!.source.says, add: [own('"toolPermission": "request-review"')] }] : []),
      ...(mode === 'unset' && !strict ? [files.oddMode ? { file, line: files.oddMode.line, remove: files.oddMode.says, add: [own('"agentMode": ""')] } : { file, line: null, remove: null, add: [own('"agentMode": ""')], where: own('at the top level of the file') }] : []),
      ...(mode === 'auto' && always ? [{ file, line: files.mode!.source.line, remove: files.mode!.source.says, add: [own('"agentMode": ""')] }] : []),
    ]
    const commandChanges = (): Change[] => [...askChanges(), ...swap(every('allow'), ['"command(git status)"', '"command(npm test)"'])]
    const stillAuto = mode === 'auto' && !always
    /** What happens to anything no rule covers, once the changes are made. */
    const rest = (what: string, actions: RuleAction[]): string => {
      if (actions.some((a) => elsewhere.kinds.has(a))) return `More rules are saved in ${elsewhere.sources[0]?.file ?? 'a file TraceGuard couldn\'t read'}, so check those too.`
      if (actions.includes('command') && stillAuto) return 'Auto mode will decide about the rest, usually without asking you.'
      if (actions.includes('command') && permission === 'proceed-in-sandbox' && boxed) return `${what} will still run without asking, but only inside the sandbox.`
      if (actions.includes('write_file') && stillAuto) return 'Auto mode can still add some new files elsewhere without asking you.'
      return `${what} will ask first.`
    }
    const fix = (title: string, text: string, changes: Change[]): Fix => ({ title: own(title), text: own(text), changes: unique(changes) })

    return {
      summary: { id: AGENT, name: own('Antigravity CLI'), found: files.found, lookedIn: files.lookedIn },
      grants: files.found ? grants : [],
      facts: {
        servers,
        project: files.projectHooks.length
          ? { sources: files.projectHooks, active: files.trusted, changes: files.projectHooks.map((s) => ({ file: s.file, line: s.line, remove: s.says, add: [] })) }
          : null,
        unattended: always && !boxed ? from(files.permission) : null,
      },
      fixes: {
        anyCommand() {
          return fix('Allow only the commands you use', `${rest('Other commands', ['command'])} The ones you list still run without asking, and so do any scripts they start.`, commandChanges())
        },
        website() {
          const changes = [...swap(everySite('allow'), ['"read_url(docs.example.com)"']), ...(freeShell ? commandChanges() : always ? askChanges() : []), ...swap(senders, [])]
          return fix('Allow only the sites you need', `${rest('Other sites', freeShell ? ['read_url', 'execute_url', 'command'].filter((a) => a !== 'command' || elsewhere.kinds.has('command')) as RuleAction[] : ['read_url', 'execute_url'])} ${freeShell ? 'Commands such as curl can reach any site too, so this limits those as well.' : 'Commands you allow might still reach other sites.'}`, changes)
        },
        secret(target) {
          const place = places.find((p) => p.target === target)!
          const names = target === '.env' ? ['.env', '.env.local', '.env.development', '.env.production'].map(own) : [safeText(place.folder.replaceAll('\\', '/'))]
          const title = `Block ${target}`
          if (names.includes(HIDDEN)) return fix(title, 'TraceGuard has no change to suggest, because the full path looks like it holds a secret. Add a "deny" rule for the folder yourself.', [])
          const line = files.denyLine ?? files.permissionsLine
          const where = files.denyLine ? 'at the end of "deny"' : files.permissionsLine ? 'in a "deny" list inside "permissions"' : 'in a "deny" list inside a new "permissions" block'
          return fix(title, `Stops its file tools. A script can still open it${freeShell ? ' while any command is allowed' : ' if you let one run outside the sandbox'}.`, [{ file, line, remove: null, add: names.map((n) => own(`"read_file(${n})"`)), where: own(where) }])
        },
        writeOutside() {
          const wide = only(rules, 'allow', 'write_file').filter((r) => r.spec === '*' || !inFolder(ctx, ruleTarget(ctx, r.spec), ctx.project))
          const open = files.outside?.value ? [{ file, line: files.outside.source.line, remove: files.outside.source.says, add: [own('"allowNonWorkspaceAccess": false')] }] : []
          return fix('Keep edits inside the project', `${rest('Edits elsewhere', ['write_file'])} Commands you allow can still write anywhere you can.`, [...swap(wide, []), ...open, ...(freeShell ? commandChanges() : askChanges())])
        },
        unattended() {
          return fix('Turn the questions back on', 'Antigravity CLI will ask again before most actions. It won\'t stop you from starting it with a flag that skips them.', commandChanges())
        },
      },
      problems: files.problems,
      cannotSee: limits(files),
    }
  },
}

function limits({ elsewhere }: AntigravityFiles): Safe[] {
  return [
    'Flags you start Antigravity CLI with, such as --dangerously-skip-permissions or --mode.',
    'Choices made during a session, such as switching mode or approving one action.',
    'Whether auto mode and the sandbox are available on your account and computer.',
    ...(elsewhere.kinds.size > 0 ? [`All of the rules in ${[...new Set(elsewhere.sources.map((s) => s.file))].join(', ') || 'the extra rule files'}, because their format isn't documented.`] : []),
    'Company settings, plugins, remote agents, and the separate rules of the Antigravity app.',
  ].map(own)
}

function unique<T extends Source | Change>(items: T[]): T[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = `${item.file}:${item.line}:${'says' in item ? item.says : `${item.remove}`}`
    return seen.has(key) ? false : (seen.add(key), true)
  })
}
