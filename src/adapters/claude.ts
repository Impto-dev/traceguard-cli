import * as path from 'node:path'
import { isInside, isWindows, type ScanContext } from '../context.ts'
import { grantId, type Action, type Change, type Confidence, type Decision, type Fix, type Grant, type Kind, type Source } from '../model.ts'
import { own, type Safe } from '../safe.ts'
import { loadClaude, type Folder, type Mode, type ServerDef, type Settings } from './claude-load.ts'
import { anyCommandRules, anySiteRules, commandRules, commandText, coversCommand, domainRules, fileRules, isIgnoredPathRule, mcpRules, samplePath, wholeTool, type List, type RuleEntry, type RuleSet } from './claude-rules.ts'
import { ranUnder } from '../commands.ts'
import { readClaudeSessions } from './claude-sessions.ts'
import type { Use } from '../sessions.ts'
import { secretPlaces } from './secrets.ts'
import type { Adapter, AgentScan, ServerFact } from './types.ts'

const AGENT = 'claude-code'

interface Verdict {
  decision: Decision
  sources: Source[]
  confidence: Confidence
  reason: string
  sandboxed?: boolean
}

/** Any program a curl-like command can send data to. */
const SENDERS = /^(curl|wget|http|https|xh|nc|ncat|netcat|Invoke-WebRequest|Invoke-RestMethod|iwr|irm)( -{1,2}\S+)* ?\*$/i

export const claude: Adapter = {
  id: AGENT,
  scan(ctx: ScanContext): AgentScan {
    const files = loadClaude(ctx)
    const all = files.settings
    const flag = (name: string) => all.map((s) => s.flags.get(name)).find((f) => f !== undefined)
    /** A few safety switches count from any file, whatever a higher one says. */
    const anyTrue = (name: string, scopes?: readonly string[]) => all.filter((s) => !scopes || scopes.includes(s.scope)).map((s) => s.flags.get(name)).find((f) => f?.value)

    // --- Rules from every file, highest file first ---
    const managedOnly = all.some((s) => s.scope === 'managed' && s.flags.get('allowManagedPermissionRulesOnly')?.value)
    const using = managedOnly ? all.filter((s) => s.scope === 'managed') : all
    const rules: RuleSet = { allow: using.filter((s) => s.active).flatMap((s) => s.rules.allow), ask: using.flatMap((s) => s.rules.ask), deny: using.flatMap((s) => s.rules.deny) }
    for (const s of using) {
      for (const list of ['allow', 'ask', 'deny'] as const) {
        for (const e of s.rules[list].filter((r) => r.hidden && r.tool !== 'Bash' && r.tool !== 'PowerShell')) {
          files.problems.push({ agent: AGENT, file: s.file, line: e.source.line, why: own('This rule looks like it holds a secret, so it is hidden. TraceGuard left it out.') })
        }
        for (const e of s.rules[list].filter(isIgnoredPathRule)) {
          files.problems.push({ agent: AGENT, file: s.file, line: e.source.line, why: own(`Claude Code ignores ${e.text}. Path rules only work for Read(...) and Edit(...).`) })
        }
      }
    }

    // --- Starting mode ---
    const noAuto = anyTrue('noAuto')
    const noBypass = anyTrue('noBypass')
    const modeSet = all.find((s) => s.mode && !((s.scope === 'project' || s.scope === 'local') && (s.mode.value === 'auto' || s.mode.value === 'bypassPermissions')))?.mode ?? null
    let mode: Mode | 'unset' = modeSet?.value ?? (noAuto ? 'default' : 'unset')
    let modeSources = modeSet ? [modeSet.source] : noAuto ? [noAuto.source] : []
    if (mode === 'auto' && noAuto) [mode, modeSources] = ['default', [noAuto.source]]
    if (mode === 'bypassPermissions' && noBypass) [mode, modeSources] = ['default', [noBypass.source]]
    const refuses = anyTrue('permissions.denyInsteadOfPrompting', ['user', 'managed'])

    const asking = (sources: Source[], reason: string): Verdict =>
      mode === 'dontAsk'
        ? { decision: 'deny', sources: [...sources, ...modeSources], confidence: 'known', reason: 'Anything that would ask is refused in this mode.' }
        : refuses
          ? { decision: 'deny', sources: [...sources, refuses.source], confidence: 'known', reason: 'Anything that would ask is refused instead.' }
          : { decision: 'ask', sources, confidence: 'known', reason }

    /** What happens when no rule says anything. */
    const base = (what: 'project-read' | 'project-write' | 'command' | 'other'): Verdict => {
      const known = (decision: Decision, reason: string): Verdict => ({ decision, sources: modeSources, confidence: 'known', reason })
      const unsure = (reason: string): Verdict => ({ decision: 'unknown', sources: modeSources, confidence: 'unknown', reason })
      if (files.settingsBroken) {
        const v = unsure('A settings file could not be read, and it might change this.')
        // The mode never decides reads inside the project, so it isn't a source for them.
        return what === 'project-read' ? { ...v, sources: [] } : v
      }
      if (what === 'project-read') return { decision: 'allow', sources: [], confidence: 'known', reason: 'Claude Code can read the folder you start it in without asking.' }
      switch (mode) {
        case 'bypassPermissions':
          return known('allow', 'Bypass mode skips the questions.')
        case 'acceptEdits':
          return what === 'project-write' ? known('allow', 'File edits are accepted automatically.') : asking(modeSources, 'No rule covers this, so it asks.')
        case 'auto':
          return what === 'project-write' ? known('allow', 'Auto mode edits project files without asking.') : unsure('Auto mode lets a background check decide, usually without asking you.')
        case 'plan':
          return what === 'command' ? unsure('While planning, a background check may decide instead of you.') : asking(modeSources, 'It asks before leaving plan mode.')
        case 'unset':
          return unsure('No mode is set. New versions start in auto mode, where a background check decides. Older versions ask.')
        default:
          return asking(modeSources, 'No rule covers this, so it asks.')
      }
    }
    const src = (entries: readonly RuleEntry[]) => entries.map((e) => e.source)
    const decide = (deny: RuleEntry[], ask: RuleEntry[], allow: RuleEntry[], fallback: () => Verdict, reason: string): Verdict => {
      if (deny.length) return { decision: 'deny', sources: src([...deny, ...ask, ...allow]), confidence: 'known', reason: 'A deny rule blocks it. Deny always wins.' }
      if (ask.length) return asking(src([...ask, ...allow]), 'An ask rule covers it. Ask wins over allow.')
      if (mode === 'bypassPermissions') return { decision: 'allow', sources: [...modeSources, ...src(allow)], confidence: 'known', reason: 'Bypass mode skips the questions.' }
      if (allow.length) return { decision: 'allow', sources: src(allow), confidence: 'known', reason }
      return fallback()
    }

    // --- Shell ---
    const boxed = !isWindows(ctx) && flag('sandbox.enabled')?.value === true
    const strictOff = all.some((s) => (s.scope === 'user' || s.scope === 'managed') && s.flags.get('sandbox.allowUnsandboxedCommands')?.value === false) || flag('sandbox.allowUnsandboxedCommands')?.value === false
    const autoBoxed = boxed && flag('sandbox.autoAllowBashIfSandboxed')?.value === true && ['default', 'acceptEdits', 'dontAsk'].includes(mode)

    const shellFor = (tool: string): Verdict => {
      const deny = wholeTool(rules, 'deny', tool)
      const ask = wholeTool(rules, 'ask', tool)
      const allow = anyCommandRules(rules, tool)
      if (!deny.length && autoBoxed && !(allow.length && !ask.length)) {
        return { decision: 'allow', sources: [flag('sandbox.autoAllowBashIfSandboxed')!.source, ...src(ask)], confidence: 'guessed', sandboxed: true, reason: 'Commands run without asking inside the sandbox. If the sandbox can\'t start, it asks.' }
      }
      if (mode === 'auto' && allow.length && !deny.length && !ask.length) {
        return { decision: 'unknown', sources: [...modeSources, ...src(allow)], confidence: 'unknown', reason: 'Auto mode sets this broad rule aside and lets a background check decide. The rule applies again in other modes and in claude -p.' }
      }
      const launcher = allow.find((e) => e.spec !== null && !/^:?\*+$/.test(e.spec))
      const verdict = decide(deny, ask, allow, () => base('command'), launcher && allow.length === 1 ? `${launcher.text} can start any other program, so any command can run.` : 'A rule allows every command.')
      if (verdict.decision === 'allow') {
        verdict.sandboxed = boxed && strictOff
        if (verdict.sandboxed) verdict.confidence = 'guessed'
        if (mode === 'unset' && allow.length) {
          verdict.confidence = 'guessed'
          verdict.reason += ' Auto mode sets this rule aside, but it applies in every other mode and in claude -p.'
        }
      }
      return verdict
    }
    const permissive: Decision[] = ['allow', 'unknown', 'ask', 'deny']
    const loosest = (a: Verdict, b: Verdict) => {
      if (a.decision === b.decision) return { ...a, sources: unique([...a.sources, ...b.sources]) }
      return permissive.indexOf(a.decision) < permissive.indexOf(b.decision) ? a : b
    }
    // Claude Code can also use PowerShell on Windows, with its own rules.
    const usesPowerShell = isWindows(ctx) || (['allow', 'ask', 'deny'] as const).some((l) => rules[l].some((e) => e.tool === 'PowerShell'))
    const shell = usesPowerShell ? loosest(shellFor('Bash'), shellFor('PowerShell')) : shellFor('Bash')
    const freeShell = shell.decision === 'allow' && !shell.sandboxed ? shell : null
    const script = own('Its file tools are blocked, but any command can run without asking, and a script could still open it.')

    // --- Files ---
    const folders: Folder[] = using.filter((s) => s.active).flatMap((s) => s.folders).filter((f) => !f.full || !isInside(ctx, f.full, ctx.project))
    const inWorking = (target: string) => isInside(ctx, target, ctx.project) || folders.some((f) => f.full && isInside(ctx, target, f.full))
    const noReads = anyTrue('permissions.blockReadsOutsideWorkingDirectories')
    const noWrites = anyTrue('permissions.blockWritesOutsideWorkingDirectories')

    const toolVerdict = (action: 'read' | 'write', target: string): Verdict => {
      const working = inWorking(target)
      const block = action === 'read' ? noReads : noWrites
      if (block && !working) return { decision: 'deny', sources: [block.source], confidence: 'known', reason: 'A setting blocks file tools outside the working folders.' }
      const list = (l: List, tools: string[]) => fileRules(ctx, rules, l, tools, target, working)
      const folder = folders.find((f) => f.full && isInside(ctx, target, f.full))
      const fallback = () => {
        const v = base(working ? (action === 'read' ? 'project-read' : 'project-write') : 'other')
        return folder ? { ...v, sources: [folder.source, ...v.sources] } : v
      }
      if (action === 'read') return decide(list('deny', ['Read']), list('ask', ['Read']), list('allow', ['Read']), fallback, 'A rule allows reading it.')
      // Edit and Write are separate tools. Path rules for Edit cover both, and a Read deny blocks both.
      const reads = list('deny', ['Read'])
      const edits = (l: List) => fileRules(ctx, { ...rules, [l]: rules[l].filter((e) => e.tool !== 'Edit' || e.spec !== null) }, l, ['Edit'], target, working)
      const verdicts = ['Edit', 'Write'].map((tool) => {
        const bare = (l: List) => [...wholeTool(rules, l, tool).filter((e) => l !== 'allow' || e.spec === null || working), ...edits(l).filter((e) => e.spec !== '*')]
        return decide([...reads, ...bare('deny')], bare('ask'), bare('allow'), fallback, 'A rule allows editing it.')
      })
      return loosest(verdicts[0]!, verdicts[1]!)
    }
    const withShell = (tool: Verdict, reach: Verdict | null, reason: string): Verdict => {
      if (!reach) return tool
      if (tool.decision === 'allow') return tool.sources.length ? { ...tool, sources: unique([...tool.sources, ...reach.sources]) } : tool
      if (tool.decision === 'deny') return { decision: 'unknown', sources: [...tool.sources, ...reach.sources], confidence: 'unknown', reason: script }
      return { decision: 'allow', sources: reach.sources, confidence: reach.confidence, reason }
    }

    const grants: Grant[] = []
    /** Which past uses fall under a grant, and the allow rules that give it. For the used report. */
    const tests = new Map<string, (use: Use) => boolean | 'maybe'>()
    const givenBy = new Map<string, RuleEntry[]>()
    const track = (id: string, test: (use: Use) => boolean | 'maybe', entries: RuleEntry[] = []) => {
      if (tests.has(id)) return
      tests.set(id, test)
      if (entries.length) givenBy.set(id, entries)
    }
    const add = (kind: Kind, action: Action, target: Safe, v: Verdict, more: Partial<Grant> = {}) => {
      const id = grantId(AGENT, kind, action, target)
      if (grants.some((g) => g.id === id)) return id
      const sources = unique(v.sources)
      grants.push({ id, agent: AGENT, kind, target, action, decision: v.decision, scope: sources[0]?.scope ?? 'default', sources, confidence: v.confidence, reason: own(v.reason), sandboxed: v.sandboxed ?? false, ...more })
      return id
    }

    // A name nobody would use, so only rules that cover everything match it.
    const inside = path.join(ctx.project, 'traceguard-sample', 'file.txt')
    const outside = path.join(path.dirname(ctx.project), 'traceguard-sample-outside', 'file.txt')
    const anyShell = 'Any command can run without asking, so a command can do this.'
    add('file', 'read', own('Project files'), withShell(toolVerdict('read', inside), freeShell, anyShell))
    add('file', 'write', own('Project files'), withShell(toolVerdict('write', inside), shell.decision === 'allow' ? shell : null, anyShell))
    add('file', 'read', own('Files outside the project'), withShell(toolVerdict('read', outside), freeShell, anyShell))
    add('file', 'write', own('Files outside the project'), withShell(toolVerdict('write', outside), freeShell, anyShell))
    const places = secretPlaces(ctx)
    const secretAt = (file: string) => places.find((p) => (p.target === '.env' ? isInside(ctx, file, ctx.project) && /^\.env(\.|$)/i.test(path.basename(file)) : isInside(ctx, file, p.folder)))
    /** Could this search have looked in the folder? */
    const through = (use: Use, folder?: string | null) =>
      use.kind === 'read' && use.search === true && (use.astray === true || (typeof folder === 'string' && (isInside(ctx, folder, use.path) || isInside(ctx, use.path, folder))))
    for (const kind of ['read', 'write'] as const) {
      const plain = (use: Use, test: (file: string) => boolean, folder?: string | null) =>
        use.kind !== kind ? false : !(kind === 'read' && secretAt(use.path)) && test(use.path) ? true : through(use, folder) && 'maybe'
      track(grantId(AGENT, 'file', kind, 'Project files'), (use) => plain(use, (file) => isInside(ctx, file, ctx.project), ctx.project))
      track(grantId(AGENT, 'file', kind, 'Files outside the project'), (use) => plain(use, (file) => !inWorking(file)))
      for (const f of folders) if (f.full) track(grantId(AGENT, 'file', kind, f.shown), (use) => plain(use, (file) => isInside(ctx, file, f.full!), f.full))
    }
    for (const p of places) track(grantId(AGENT, 'secret', 'read', p.target), (use) => use.kind === 'read' && (secretAt(use.path) === p || (through(use, p.target === '.env' ? ctx.project : p.folder) && 'maybe')))
    for (const f of folders) {
      if (!f.full) continue
      const target = path.join(f.full, 'traceguard-sample', 'file.txt')
      add('file', 'read', f.shown, withShell(toolVerdict('read', target), freeShell, anyShell))
      add('file', 'write', f.shown, withShell(toolVerdict('write', target), freeShell, anyShell))
    }

    const hides = using.flatMap((s) => s.sandboxHides)
    for (const place of places) {
      const boxedShell = shell.decision === 'allow' && shell.sandboxed && !place.hiddenInClaudeSandbox && !hides.length ? shell : null
      const verdicts = place.files.map((file) => withShell(toolVerdict('read', file), freeShell ?? boxedShell, anyShell))
      add('secret', 'read', place.target, verdicts.reduce(loosest), { present: place.present })
    }

    // Path rules that the rows above don't already cover.
    const covered = [inside, outside, ...places.flatMap((p) => [...p.files, path.join(p.folder, p.target === '.env' ? '.env' : 'traceguard-sample')])]
    for (const list of ['deny', 'ask', 'allow'] as const) {
      for (const e of rules[list]) {
        if ((e.tool !== 'Read' && e.tool !== 'Edit') || e.spec === null || e.spec === '*' || e.hidden || e.spec.startsWith('!')) continue
        const single: RuleSet = { allow: [], ask: [], deny: [], [list]: [e] }
        if (covered.some((t) => fileRules(ctx, single, list, ['Read', 'Edit'], t, true).length)) continue
        const action = e.tool === 'Read' ? 'read' : 'write'
        const verdict = toolVerdict(action, samplePath(ctx, e.spec, e.anchor))
        const id = add('file', action, e.spec, withShell({ ...verdict, sources: unique([...verdict.sources, e.source]) }, freeShell, anyShell))
        track(id, (use) => use.kind === action && (fileRules(ctx, single, list, ['Read', 'Edit'], use.path, true).length > 0 || (use.search === true && 'maybe')))
      }
    }

    // --- Commands ---
    const anyCommand = add('command', 'run', own('Any shell command'), shell)
    track(anyCommand, (use) => use.kind === 'command', ['Bash', 'PowerShell'].flatMap((t) => anyCommandRules(rules, t)))
    for (const tool of ['Bash', 'PowerShell'] as const) {
      for (const list of ['deny', 'ask', 'allow'] as const) {
        for (const e of rules[list]) {
          if (e.tool !== tool || e.spec === null || /^:?\*+$/.test(e.spec) || /^(run_in_background|dangerouslyDisableSandbox|command)\s*:/.test(e.spec)) continue
          // Each hidden command keeps its own row, so none goes missing.
          const text = e.hidden ? `(hidden command: ${e.source.file}, line ${e.source.line})` : commandText(e.spec)
          const verdict = e.hidden
            ? decide(list === 'deny' ? [e] : [], list === 'ask' ? [e] : [], list === 'allow' ? [e] : [], () => base('command'), 'A rule allows it.')
            : decide(commandRules(rules, 'deny', tool, text), commandRules(rules, 'ask', tool, text), commandRules(rules, 'allow', tool, text), () => base('command'), 'A rule allows this command.')
          const id = add('command', 'run', own(tool === 'Bash' ? text : `PowerShell ${text}`), verdict)
          if (e.hidden) {
            // Its text is gone, so any command could have been this one.
            track(id, (use) => use.kind === 'command' && use.tool === tool && 'maybe')
            continue
          }
          const same = rules.allow.filter((r) => r.tool === tool && r.spec !== null && commandText(r.spec) === text)
          // Another rule that covers it too would keep it allowed.
          const wider = rules.allow.some((r) => r.tool === tool && !same.includes(r) && r.spec !== null && !r.hidden && coversCommand(r.spec, text))
          track(id, (use) => use.kind === 'command' && use.tool === tool && (use.text === null ? 'maybe' : ranUnder(text, use.text, tool, coversCommand)), wider ? [] : same)
        }
      }
    }

    // --- Network ---
    const fetch = decide(anySiteRules(rules, 'deny'), anySiteRules(rules, 'ask'), anySiteRules(rules, 'allow'), () => base('other'), 'A rule allows every website.')
    const senders = rules.allow.filter((e) => (e.tool === 'Bash' || e.tool === 'PowerShell') && e.spec !== null && !e.hidden && SENDERS.test(commandText(e.spec)) && !commandRules(rules, 'deny', e.tool, commandText(e.spec)).length && !commandRules(rules, 'ask', e.tool, commandText(e.spec)).length)
    const sending = freeShell ?? (senders.length && !boxed ? { decision: 'allow' as const, sources: src(senders), confidence: 'known' as const, reason: '' } : null)
    const website: Verdict = !sending ? fetch
      : fetch.decision === 'allow' ? { ...fetch, sources: [...fetch.sources, ...sending.sources] }
      : { decision: 'allow', sources: sending.sources, confidence: sending.confidence, reason: freeShell ? 'Any command can run without asking, and commands such as curl can reach any site.' : 'A rule allows a command that can reach any site.' }
    track(add('network', 'send', own('Any website'), website), (use) => use.kind === 'site', sending ? [] : anySiteRules(rules, 'allow'))
    track(add('network', 'read', own('Web search'), decide(wholeTool(rules, 'deny', 'WebSearch'), wholeTool(rules, 'ask', 'WebSearch'), wholeTool(rules, 'allow', 'WebSearch'), () => base('other'), 'A rule allows web search.')), (use) => use.kind === 'search', wholeTool(rules, 'allow', 'WebSearch'))
    for (const list of ['deny', 'ask', 'allow'] as const) {
      for (const e of rules[list]) {
        const domain = e.tool === 'WebFetch' && e.spec ? /^domain:(.+)$/.exec(e.spec)?.[1]?.toLowerCase() : undefined
        if (!domain || domain === '*') continue
        const id = add('network', 'send', own(domain), decide(domainRules(rules, 'deny', domain), domainRules(rules, 'ask', domain), domainRules(rules, 'allow', domain), () => base('other'), 'A rule allows this site.'))
        track(id, (use) => use.kind === 'site' && (domain.startsWith('*.') ? use.domain.endsWith(domain.slice(1)) : use.domain === domain), anySiteRules(rules, 'allow').length ? [] : domainRules(rules, 'allow', domain))
      }
    }

    // --- MCP servers ---
    const servers: ServerFact[] = []
    const seen = new Set<string>()
    for (const def of files.servers) {
      const same = files.servers.filter((s) => s.name === def.name)
      const first = !seen.has(def.name)
      seen.add(def.name)
      const verdict = serverVerdict(def, same)
      if (first) track(add('mcp', 'use', def.name, verdict), (use) => use.kind === 'mcp' && def.key !== null && use.name.startsWith(`mcp__${def.key}__`), def.key ? mcpRules(rules, 'allow', def.key) : [])
      servers.push({ name: def.name, grant: grantId(AGENT, 'mcp', 'use', def.name), active: first && verdict.decision !== 'deny', source: def.source, pkg: def.pkg, secrets: def.secrets })
      if (!first || !def.key || verdict.decision === 'deny') continue
      for (const list of ['deny', 'ask', 'allow'] as const) {
        for (const e of rules[list]) {
          const tool = e.tool.startsWith(`mcp__${def.key}__`) ? e.tool.slice(def.key.length + 7) : ''
          if (tool === '' || tool === '*' || e.spec !== null) continue
          const id = add('mcp', 'use', own(`${def.name}: ${tool}`), decide(mcpRules(rules, 'deny', def.key, tool), mcpRules(rules, 'ask', def.key, tool), mcpRules(rules, 'allow', def.key, tool), () => verdict, 'A rule allows this tool.'))
          track(id, (use) => use.kind === 'mcp' && use.name === `mcp__${def.key}__${tool}`, verdict.decision === 'allow' ? [] : rules.allow.filter((r) => r.tool === e.tool && r.spec === null))
        }
      }
    }

    function serverVerdict(def: ServerDef, same: ServerDef[]): Verdict {
      const at = same.map((s) => s.source)
      const no = (reason: string, sources: Source[] = []): Verdict => ({ decision: 'deny', sources: [...sources, ...at], confidence: 'known', reason })
      const unsure = (reason: string, sources: Source[] = []): Verdict => ({ decision: 'unknown', sources: [...sources, ...at], confidence: 'unknown', reason })
      if (files.onlyManagedServers && def.from !== 'managed') return no('Your organisation replaces all other servers with its own.')
      if (def.key && files.switchedOff.has(def.key)) return no('You switched this server off for this project.')
      const denied = all.flatMap((s) => s.deniedServers)
      const named = denied.filter((d) => d.name !== null && d.name === def.key)
      if (named.length) return no('A setting blocks this server.', named.map((d) => d.source))
      const limitedTo = all.some((s) => s.allowedServers) ? all.flatMap((s) => s.allowedServers ?? []) : null
      if (limitedTo && !limitedTo.some((a) => a.name === def.key)) {
        const other = limitedTo.find((a) => a.name === null)
        return other ? unsure('Servers are limited by address or command, which TraceGuard does not compare.', [other.source]) : no('A setting only allows other servers.', limitedTo.map((a) => a.source))
      }
      const byAddress = denied.find((d) => d.name === null)
      if (byAddress) return unsure('Some servers are blocked by address or command, which TraceGuard does not compare.', [byAddress.source])
      if (def.from === 'project') {
        const rejected = all.flatMap((s) => s.rejectedServers).filter((r) => r.name === def.key)
        if (rejected.length) return no('A setting rejects this server.', rejected.map((r) => r.source))
        const trusting = all.filter((s) => s.active)
        const every = trusting.map((s) => s.flags.get('enableAllProjectMcpServers')).find((f) => f !== undefined)
        const approved = (every?.value ? [every.source] : []).concat(trusting.flatMap((s) => s.approvedServers).filter((r) => r.name === def.key).map((r) => r.source))
        const skips = mode === 'bypassPermissions' && anyTrue('skipDangerousModePermissionPrompt', ['user', 'managed'])
        if (!approved.length && !skips) {
          if (files.settingsBroken) return unsure('A settings file could not be read, and it might approve this server.')
          return { decision: 'ask', sources: at, confidence: 'known', reason: 'It comes with the project, so Claude Code asks before connecting to it.' }
        }
        at.push(...approved)
      }
      if (!def.key) return unsure('Its name was hidden, so its rules could not be compared.')
      const v = decide(mcpRules(rules, 'deny', def.key), mcpRules(rules, 'ask', def.key), mcpRules(rules, 'allow', def.key), () => ({ ...base('other'), sources: [] }), 'A rule allows every tool on this server.')
      return { ...v, sources: [...v.sources, ...at] }
    }

    // --- What the project itself brings ---
    const shared = all.find((s) => s.scope === 'project')
    const projectSources: Source[] = []
    if (shared && !managedOnly) {
      projectSources.push(...src(shared.rules.allow.filter((e) => !isIgnoredPathRule(e))), ...shared.folders.map((f) => f.source))
      if (shared.mode && shared.mode.value === 'acceptEdits') projectSources.push(shared.mode.source)
    }
    if (shared) {
      const hooksOff = flag('disableAllHooks')?.value || anyTrue('allowManagedHooksOnly', ['managed'])
      if (!hooksOff) projectSources.push(...shared.hooks)
      projectSources.push(...shared.helpers, ...shared.approvedServers.map((s) => s.source))
      const every = shared.flags.get('enableAllProjectMcpServers')
      if (every?.value) projectSources.push(every.source)
    }

    // --- Fixes ---
    const swap = (entries: RuleEntry[], lines: string[]): Change[] =>
      entries.map((e, i) => ({ file: e.source.file, line: e.source.line, remove: e.source.says, add: i === 0 ? lines.map(own) : [] }))
    const user = all.find((s) => s.scope === 'user')
    const modeChanges = (): Change[] => {
      const bypassing = all.filter((s) => (s.scope === 'user' || s.scope === 'managed') && s.mode?.value === 'bypassPermissions')
      return bypassing.map((s) => ({ file: s.file, line: s.mode!.source.line, remove: s.mode!.source.says, add: [own('"defaultMode": "default"')] }))
    }
    const askChange = (): Change[] =>
      mode === 'unset' ? [{ file: files.userFile, line: user?.permissionsLine ?? null, remove: null, add: [own('"defaultMode": "default"')], where: own(user?.permissionsLine ? 'inside "permissions"' : 'in a new "permissions" block') }] : []
    /** What happens to anything no rule covers, once the mode changes above are made. */
    const rest = (what: string): string => {
      const next = mode === 'bypassPermissions' || mode === 'unset' ? 'default' : mode
      return next === 'dontAsk' || refuses ? `${what} will be refused.` : next === 'auto' ? `Auto mode will decide about the rest, usually without asking you.` : `${what} will ask first.`
    }
    const shellRules = () => ['Bash', 'PowerShell'].flatMap((t) => anyCommandRules(rules, t))
    const commandChanges = () => [...modeChanges(), ...swap(shellRules(), ['"Bash(git status)"', '"Bash(npm test)"'])]
    const managedNote = (changes: Change[]) => (changes.some((c) => all.some((s) => s.scope === 'managed' && s.file === c.file)) ? ' Your organisation set part of this, so ask them to change it.' : '')
    const fix = (title: string, text: string, changes: Change[]): Fix => ({ title: own(title), text: own(text + managedNote(changes)), changes })
    const several = (changes: Change[]) => (new Set(changes.filter((c) => c.remove).map((c) => c.file)).size > 1 ? 'More than one file grants this, so change them all. ' : '')

    return {
      summary: { id: AGENT, name: own('Claude Code'), found: files.found, lookedIn: files.lookedIn },
      grants: files.found ? grants : [],
      facts: {
        servers,
        project: projectSources.length && shared ? { sources: projectSources, active: shared.active, // Without a mode here, your own could be looser, so it is set to ask instead.
          changes: projectSources.map((s) => ({ file: s.file, line: s.line, remove: s.says, add: s === shared.mode?.source ? [own('"defaultMode": "default"')] : [] })) } : null,
        unattended: mode === 'bypassPermissions' && !(boxed && strictOff) ? modeSources : null,
      },
      fixes: {
        anyCommand() {
          const changes = [...commandChanges(), ...askChange()]
          return fix('Allow only the commands you use', `${several(changes)}${rest('Other commands')} The ones you list still run without asking, and so do any scripts they start.`, changes)
        },
        website() {
          const entries = anySiteRules(rules, 'allow')
          const changes = unique([...swap(entries, ['"WebFetch(domain:docs.example.com)"']), ...(freeShell ? commandChanges() : modeChanges()), ...swap(senders, []), ...askChange()])
          return fix('Allow only the sites you need', `${several(changes)}${rest('Other sites')} ${freeShell ? 'Commands such as curl can reach any site too, so this limits those as well.' : 'Commands you allow might still reach other sites.'}`, changes)
        },
        secret(target) {
          const lines = target === '.env' ? ['"Read(.env)"', '"Read(.env.*)"'] : [`"Read(${target}/**)"`]
          // Your own rules don't count when an organisation only lets its own in.
          const into = managedOnly ? using[0] : user
          const line = into?.denyLine ?? into?.permissionsLine ?? null
          // At the end, because a "!" rule after it could take it back out.
          const where = into?.denyLine ? 'at the end of "deny"' : into?.permissionsLine ? 'in a "deny" list inside "permissions"' : 'in a "deny" list inside a new "permissions" block'
          return fix(`Block ${target}`, `Stops its file tools and simple commands such as cat. A script can still open it${shell.decision === 'allow' ? ' while any command is allowed' : ' if you let one run'}.`, [{ file: into?.file ?? files.userFile, line, remove: null, add: lines.map(own), where: own(where) }])
        },
        writeOutside() {
          const entries = rules.allow.filter((e) => ((e.tool === 'Edit' || e.tool === 'Write') && e.spec === null) || (e.tool === 'Edit' && e.spec && e.spec !== '*' && !e.hidden && !isInside(ctx, samplePath(ctx, e.spec, e.anchor), ctx.project)))
          const changes = unique([
            ...entries.map((e) => ({ file: e.source.file, line: e.source.line, remove: e.source.says, add: e.spec === null ? [own(`"${e.tool}(*)"`)] : [] })),
            ...folders.map((f) => ({ file: f.source.file, line: f.source.line, remove: f.source.says, add: [] })),
            ...(freeShell ? commandChanges() : modeChanges()),
            ...askChange(),
          ])
          return fix('Keep edits inside the project', `${several(changes)}${rest('Edits elsewhere')}${folders.length ? ' Folders you added are treated like any other folder again.' : ''} Commands you allow can still write anywhere you can.`, changes)
        },
        unattended() {
          const changes = commandChanges()
          return fix('Turn the questions back on', `${several(changes)}Claude Code will ask again before most actions. It won't stop you from starting it with a flag that skips them.`, changes)
        },
      },
      problems: files.problems,
      cannotSee: limits(all),
      usage: {
        read: readClaudeSessions,
        match: (use) => [...tests].flatMap(([id, test]) => {
          const ran = test(use)
          return ran ? [[id, ran] as [string, true | 'maybe']] : []
        }),
        remove(id) {
          const entries = givenBy.get(id)
          // Without the rule, the starting mode decides. Only offer this when that means asking or refusing.
          const next = base(id === anyCommand || id.includes(':command:') ? 'command' : 'other').decision
          if (!entries || (next !== 'ask' && next !== 'deny') || (id !== anyCommand && id.includes(':command:') && shell.decision === 'allow')) return null
          const changes = swap(entries, [])
          return fix("Take it out if you don't need it", `${several(changes)}${next === 'ask' ? 'Claude Code will ask first the next time it needs this.' : 'Claude Code will be refused the next time it needs this.'}`, changes)
        },
        narrow(programs) {
          const lines = (['Bash', 'PowerShell'] as const).flatMap((tool) => programs[tool].map((p) => `"${tool}(${p} *)"`))
          const given = shellRules()
          if (shell.decision !== 'allow' || !given.length || mode === 'bypassPermissions' || mode === 'auto') return null
          // Never allow something new: not in a file that didn't allow it, and not for a shell that wasn't open.
          const open = (tool: string) => given.some((e) => e.tool === tool && (e.spec === null || /^:?\*+$/.test(e.spec)))
          if (new Set(given.map((e) => e.source.file)).size > 1 || (['Bash', 'PowerShell'] as const).some((tool) => programs[tool].length && !open(tool))) return null
          const changes = [...swap(given, lines), ...askChange()]
          return fix('Allow only the programs it ran', `${several(changes)}${rest('Other commands')} Scripts that these programs start can still do anything.`, changes)
        },
      },
    }
  },
}

function limits(settings: Settings[]): Safe[] {
  const plugins = settings.reduce((n, s) => n + s.pluginCount, 0)
  return [
    'Flags you start Claude Code with, such as --dangerously-skip-permissions.',
    'Choices made during a session, such as switching mode or approving one action.',
    'Company settings sent from claude.ai, the Windows registry or a macOS profile.',
    plugins > 0 ? `What your ${plugins === 1 ? 'plugin adds' : `${plugins} plugins add`}, such as hooks and servers. Also skills and claude.ai connectors.` : 'Plugins, skills and claude.ai connectors.',
  ].map(own)
}

function unique<T extends Source | Change>(items: T[]): T[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = `${item.file}:${item.line}:${'says' in item ? item.says : `${item.remove}`}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

