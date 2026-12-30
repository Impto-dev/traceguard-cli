import * as path from 'node:path'
import { isInside, isWindows, normal, show, type ScanContext } from '../context.ts'
import { grantId, type Action, type Change, type Confidence, type Decision, type Fix, type Grant, type Kind, type Source } from '../model.ts'
import { HIDDEN, own, type Safe } from '../safe.ts'
import type { Use } from '../sessions.ts'
import { LAUNCHERS, pathGlob } from './claude-rules.ts'
import { loadCodex, tomlKey, type Access, type PathEntry, type Profile } from './codex-load.ts'
import { covers, isAscii, ranUnderRule, type PrefixRule } from './codex-rules.ts'
import { readCodexSessions } from './codex-sessions.ts'
import { secretPlaces } from './secrets.ts'
import type { Adapter, AgentScan, ServerFact } from './types.ts'

const AGENT = 'codex'

interface Verdict {
  decision: Decision
  sources: Source[]
  confidence: Confidence
  reason: string
  sandboxed?: boolean
}

type Reach = { access: Access | null; sources: Source[]; guessed?: boolean }

/** What the sandbox lets commands do. */
interface Box {
  kind: 'none' | 'box' | 'unknown'
  /** The settings that chose it. */
  sources: Source[]
  guessed: boolean
  reach(target: string): Reach
  network: { on: boolean; sources: Source[] }
  why: string
}

const SENDERS = /^(curl|wget|http|https|xh|nc|ncat|netcat)$/i

export const codex: Adapter = {
  id: AGENT,
  scan(ctx: ScanContext): AgentScan {
    const files = loadCodex(ctx)
    const limits = files.requirements
    const trust = files.trust
    const inside = path.join(ctx.project, 'traceguard-sample', 'file.txt')
    const outside = path.join(path.dirname(ctx.project), 'traceguard-sample-outside', 'file.txt')
    const weakWindows = isWindows(ctx) && files.windowsSandbox?.value === 'unelevated'

    // --- Which permission system is in use? ---
    const legacy = files.sandboxModes[0]
    const useProfiles = limits.profiles !== null || (!legacy && files.defaults.length > 0)
    const box = files.broken ? unknownBox('A config file could not be read, and it might change this.') : useProfiles ? profileBox() : legacyBox()

    function unknownBox(why: string, sources: Source[] = []): Box {
      return { kind: 'unknown', sources, guessed: true, reach: () => ({ access: null, sources }), network: { on: false, sources }, why }
    }
    function noBox(sources: Source[]): Box {
      if (limits.denyRead.length) return unknownBox('Your organisation blocks reading some files, so Codex picks a stricter setting than this.', [limits.denyRead[0]!.source, ...sources])
      return { kind: 'none', sources, guessed: false, reach: () => ({ access: 'write', sources }), network: { on: true, sources }, why: '' }
    }
    function legacyBox(): Box {
      let mode = legacy?.value as string | undefined
      let sources = legacy ? [legacy.source] : []
      if (!mode) {
        // Out of the box, Codex picks a sandbox by looking at the folder.
        if (trust?.value === 'trusted') [mode, sources] = ['workspace-write', [trust.source]]
        else if (trust || !files.inGit) mode = 'read-only'
        else return { ...unknownBox('No sandbox is set. Codex picks one when you first open the folder.'), reach: (t) => ({ access: 'read', sources: [], guessed: !isInside(ctx, t, ctx.project) }) }
      }
      const allowed = limits.sandboxes
      if (allowed && !allowed.value.includes(own(mode))) return unknownBox('Your organisation does not allow this sandbox setting, so Codex picks another.', [allowed.source, ...sources])
      if (mode === 'danger-full-access') return noBox(sources)
      const network = files.networks[0]
      const writes = mode === 'workspace-write'
      return {
        kind: 'box', sources, guessed: !legacy, why: '',
        reach: (target) => {
          const denied = limits.denyRead.find((d) => matches(d.value, '.', target))
          if (denied) return { access: 'deny', sources: [denied.source] }
          if (writes && isInside(ctx, target, ctx.project)) return { access: 'write', sources, guessed: !legacy }
          const root = writes ? files.roots.find((r) => r.full && isInside(ctx, target, r.full)) : undefined
          return root ? { access: 'write', sources: [root.source] } : { access: 'read', sources, guessed: !legacy }
        },
        network: writes && network ? { on: network.value, sources: network.value ? [network.source] : [...sources, network.source] } : { on: false, sources },
      }
    }

    /** A profile and its parents, nearest first. The last one is always built in, or null. */
    function profileBox(): Box {
      const chosen = files.defaults[0]
      const allowed = limits.profiles
      if (!chosen) return unknownBox('Your organisation limits permission profiles, and no profile is chosen.', allowed ? [allowed.source] : [])
      if (allowed && !allowed.value.includes(chosen.value)) return unknownBox('Your organisation does not allow this profile, so Codex picks another.', [allowed.source, chosen.source])
      if (chosen.value === ':danger-full-access') return noBox([chosen.source])
      const chain: Profile[] = []
      let next = chosen
      while (!next.value.startsWith(':')) {
        const p = [...files.profiles.values()].find((x) => x.name === next.value)
        if (!p || p.name === HIDDEN || chain.includes(p)) return unknownBox('The permission profile it uses could not be found.', [next.source])
        chain.push(p)
        if (!p.extends) break
        next = p.extends
      }
      const builtIn = next.value.startsWith(':') ? next : null
      if (builtIn && builtIn.value !== ':workspace' && builtIn.value !== ':read-only') return unknownBox('TraceGuard does not know this permission profile.', [builtIn.source])
      // A child's entry replaces the same entry in its parent.
      const entries: PathEntry[] = []
      for (const p of chain) for (const e of p.entries) if (e.base === null || !entries.some((x) => x.base === e.base && x.sub === e.sub)) entries.push(e)
      const roots = [ctx.project, ...chain.flatMap((p) => p.roots.map((r) => r.value as string))]
      const network = chain.map((p) => p.network).find((n) => n !== null)
      const rank = { read: 0, write: 1, deny: 2 }
      const reach = (target: string): Reach => {
        const managed = limits.denyRead.find((d) => matches(d.value, '.', target))
        if (managed) return { access: 'deny', sources: [managed.source] }
        let best: { access: Access; weight: number; sources: Source[]; guessed: boolean } | null = null
        const offer = (access: Access, weight: number, source: Source, guessed = false) => {
          if (!best || weight > best.weight || (weight === best.weight && rank[access] > rank[best.access])) best = { access, weight, sources: [source], guessed }
        }
        for (const e of entries) {
          if (e.base === null) continue
          for (const base of e.base === ':workspace_roots' ? roots : [e.base]) {
            const weight = matches(base, e.sub, target)
            if (weight) offer(e.access, weight, e.source)
          }
        }
        if (builtIn) {
          offer('read', 1, builtIn.source, !isInside(ctx, target, ctx.project))
          if (builtIn.value === ':workspace') for (const root of roots) if (isInside(ctx, target, root)) offer('write', depth(root), builtIn.source)
        }
        return best ?? { access: null, sources: [chain.at(-1)?.filesystem ?? chain[0]!.line] }
      }
      return {
        kind: 'box', sources: [chosen.source], guessed: false, reach, why: '',
        network: network ? { on: network.value, sources: [network.source] } : { on: false, sources: [builtIn?.source ?? chain.at(-1)!.line] },
      }
    }

    function depth(p: string): number {
      return normal(ctx, p).split('/').filter(Boolean).length + 1
    }
    /** How exactly a path setting covers a target. Zero means it doesn't. */
    function matches(base: string, sub: string, target: string): number {
      if (base === ':root') return 1
      if (base.startsWith(':')) return 0
      const full = normal(ctx, base.replace(/^~(?=[\\/]|$)/, () => ctx.home))
      const text = sub === '.' ? full : `${full}/${normal(ctx, sub)}`
      const at = normal(ctx, target)
      if (!/[*?]/.test(text)) return isInside(ctx, at, text) ? depth(text) : 0
      // Wildcards can name one file, so they count as exact as the file itself.
      return pathGlob(text)(at) ? depth(at) : 0
    }

    // --- What happens when something needs more than the sandbox gives ---
    const approval = files.approvals[0]
    const strict = trust?.value === 'untrusted' && !approval
    const escalate = (sources: Source[], category = 'sandbox_approval'): Verdict => {
      const reviewer = files.reviewer
      const policy = approval ? [approval.source] : strict ? [trust!.source] : []
      if (files.broken) return { decision: 'unknown', sources: [], confidence: 'unknown', reason: box.why }
      if (limits.approvals && approval && !limits.approvals.value.includes(approval.value)) return { decision: 'unknown', sources: [...sources, limits.approvals.source, ...policy], confidence: 'unknown', reason: 'Your organisation does not allow this approval setting, so Codex picks another.' }
      if (approval?.value === 'never') return { decision: 'deny', sources: [...sources, ...policy], confidence: 'known', reason: 'The settings don\'t allow it, and Codex is set never to ask.' }
      const off = files.granular.get(category)
      if (off && !off.value) return { decision: 'deny', sources: [...sources, off.source], confidence: 'known', reason: 'Codex is set to refuse this instead of asking.' }
      if (reviewer?.value === 'auto_review') return { decision: 'unknown', sources: [...sources, reviewer.source], confidence: 'unknown', reason: 'A second AI reviews these requests instead of you.' }
      return { decision: 'ask', sources: [...sources, ...policy], confidence: 'known', reason: strict ? 'You marked this project as untrusted, so commands ask first.' : 'The sandbox doesn\'t allow it, so Codex asks first.' }
    }
    /** An answer that rests on a sandbox nobody set is a guess too. */
    const guess = (v: Verdict, guessed = false): Verdict => (guessed && v.confidence === 'known' ? { ...v, confidence: 'guessed' } : v)
    const strictly = (sources: Source[]): Verdict => {
      const v = escalate([])
      return { ...v, sources: unique([...v.sources, ...sources]) }
    }

    // --- Rules that let commands out of the sandbox ---
    const stricter = (rule: PrefixRule) => files.rules.filter((r) => r !== rule && r.decision !== 'allow' && rule.pattern && covers(r, rule.pattern))
    const freed = files.rules.filter((r) => r.decision === 'allow' && r.pattern && !stricter(r).length)
    const words = (r: PrefixRule) => r.pattern!.map((s) => s[0]!.replace(/^.*[\\/]/, '').replace(/\.exe$/i, ''))
    const launchers = files.broken ? [] : freed.filter((r) => r.pattern!.length <= 2 && r.pattern!.some((_, i) => i === 0) && r.pattern![0]!.some((first) => LAUNCHERS.test(`${[first.replace(/^.*[\\/]/, '').replace(/\.exe$/i, ''), ...words(r).slice(1)].join(' ')} *`)))
    const senders = files.broken ? [] : freed.filter((r) => r.pattern!.length === 1 && r.pattern![0]!.some((w) => SENDERS.test(w.replace(/^.*[\\/]/, '').replace(/\.exe$/i, ''))))
    const free: Verdict | null = launchers.length
      ? { decision: 'allow', sources: launchers.map((r) => r.source), confidence: 'known', reason: 'A rule lets a shell or interpreter run outside the sandbox without asking, so any command can.' }
      : null

    const grants: Grant[] = []
    const add = (kind: Kind, action: Action, target: Safe, v: Verdict, more: Partial<Grant> = {}) => {
      const id = grantId(AGENT, kind, action, target)
      if (grants.some((g) => g.id === id)) return
      const sources = unique(v.sources)
      grants.push({ id, agent: AGENT, kind, target, action, decision: v.decision, scope: sources[0]?.scope ?? 'default', sources, confidence: v.confidence, reason: own(v.reason), sandboxed: v.decision === 'allow' && (v.sandboxed ?? false), ...more })
    }
    const unsure = (reason: string, sources: Source[]): Verdict => ({ decision: 'unknown', sources, confidence: 'unknown', reason })

    const fileVerdict = (action: 'read' | 'write', target: string): Verdict => {
      const r = box.reach(target)
      if (free) return r.access === 'deny' ? unsure('The sandbox blocks it, but a rule lets any command run outside the sandbox.', [...r.sources, ...free.sources]) : { ...free, reason: free.reason }
      if (box.kind === 'unknown' && !(action === 'read' && r.access === 'read' && isInside(ctx, target, ctx.project))) return unsure(box.why, box.sources)
      if (r.access === 'deny') {
        const managed = limits.denyRead.some((d) => r.sources.includes(d.source))
        if (strict) return strictly(r.sources)
        if (weakWindows || (managed && isWindows(ctx))) return unsure('This sandbox can\'t block commands from reading single files on Windows.', [...r.sources, ...(weakWindows ? [files.windowsSandbox!.source] : [])])
        return { decision: 'deny', sources: r.sources, confidence: 'known', reason: 'Commands in the sandbox can\'t open it. One you approve to run outside the sandbox still could.' }
      }
      const works = r.access === 'write' || (action === 'read' && r.access === 'read')
      if (works && strict) return strictly(r.sources)
      if (works) return { decision: 'allow', sources: r.sources, confidence: r.guessed ? 'guessed' : 'known', sandboxed: box.kind === 'box', reason: box.kind === 'none' ? 'There is no sandbox, so commands can do this.' : action === 'read' ? 'The sandbox lets commands read this without asking.' : 'The sandbox lets commands change this without asking.' }
      return guess(escalate(r.sources), box.guessed)
    }

    // --- Files and secrets ---
    add('file', 'read', own('Project files'), fileVerdict('read', inside))
    add('file', 'write', own('Project files'), fileVerdict('write', inside))
    add('file', 'read', own('Files outside the project'), fileVerdict('read', outside))
    add('file', 'write', own('Files outside the project'), fileVerdict('write', outside))
    const places = secretPlaces(ctx)
    const order: Decision[] = ['allow', 'unknown', 'ask', 'deny']
    for (const place of places) {
      const verdicts = place.files.map((f) => fileVerdict('read', f))
      add('secret', 'read', place.target, verdicts.reduce((a, b) => (order.indexOf(b.decision) < order.indexOf(a.decision) ? b : a)), { present: place.present })
    }
    if (box.kind === 'box' && !useProfiles && (legacy?.value ?? 'workspace-write') === 'workspace-write') {
      for (const r of files.roots) if (r.full && !isInside(ctx, r.full, ctx.project)) add('file', 'write', r.shown, fileVerdict('write', path.join(r.full, 'traceguard-sample')))
    }
    if (box.kind === 'box' && useProfiles) {
      const covered = [inside, outside, ...places.flatMap((p) => p.files)]
      for (const p of files.profiles.values()) {
        if (!inUse(p.name)) continue
        for (const r of p.roots) add('file', 'write', show(ctx, r.value), fileVerdict('write', path.join(r.value, 'traceguard-sample')))
        for (const e of p.entries) {
          if (e.base === null || (e.base.startsWith(':') && e.base !== ':workspace_roots')) continue
          const base = e.base === ':workspace_roots' ? ctx.project : e.base
          if (covered.some((t) => matches(base, e.sub, t))) continue
          const target = path.join(base.replace(/^~(?=[\\/]|$)/, () => ctx.home), e.sub.replace(/\*\*?|\?/g, 'traceguard-sample'))
          const shown = e.base === ':workspace_roots' ? e.sub : e.sub === '.' ? e.base : own(`${e.base}/${e.sub}`)
          const action = e.access === 'write' ? 'write' : 'read'
          add('file', action, shown, fileVerdict(action, target))
        }
      }
    }
    function inUse(name: Safe): boolean {
      let next = files.defaults[0]?.value
      for (let i = 0; next && i < 20; i++) {
        if (next === name) return true
        next = [...files.profiles.values()].find((p) => p.name === next)?.extends?.value
      }
      return false
    }

    // --- Commands ---
    const shell: Verdict = free ?? (box.kind === 'unknown' ? unsure(box.why, box.sources) : strict ? strictly(box.sources) : { decision: 'allow', sources: box.sources, confidence: box.guessed ? 'guessed' : 'known', sandboxed: box.kind === 'box', reason: box.kind === 'none' ? 'There is no sandbox, and commands run without asking.' : 'Commands run without asking inside the sandbox.' })
    add('command', 'run', own('Any shell command'), shell)
    for (const rule of files.rules) {
      const target = own(rule.pattern ? `${rule.text} *` : `(hidden command: ${rule.source.file}, line ${rule.source.line})`)
      const over = stricter(rule)
      const worst = over.find((r) => r.decision === 'forbidden') ?? (rule.decision === 'allow' ? over[0] : undefined) ?? rule
      const sources = unique([worst.source, ...over.map((r) => r.source), rule.source])
      if (files.broken) add('command', 'run', target, unsure(box.why, sources))
      else if (worst.decision === 'forbidden') add('command', 'run', target, { decision: 'deny', sources, confidence: 'known', reason: 'A rule forbids it.' })
      else if (worst.decision === 'prompt') add('command', 'run', target, { ...escalate(sources, 'rules'), ...(approval?.value === 'never' ? {} : { reason: 'A rule makes it ask first.' }) })
      else add('command', 'run', target, { decision: 'allow', sources, confidence: 'known', reason: 'A rule lets it run outside the sandbox without asking.' })
    }

    // --- Network ---
    const net = box.network
    const profileDomains = useProfiles && files.networkProxy?.value ? [...files.profiles.values()].filter((p) => inUse(p.name)).flatMap((p) => p.domains) : []
    const wide = profileDomains.find((d) => d.name === '*' && d.allow)
    const limited = box.kind === 'box' && useProfiles && files.networkProxy?.value === true && !wide
    let website: Verdict
    if (free) website = free
    else if (senders.length) website = { decision: 'allow', sources: senders.map((r) => r.source), confidence: 'known', reason: 'A rule lets a command that can reach any site run outside the sandbox.' }
    else if (box.kind === 'unknown') website = unsure(box.why, box.sources)
    else if (net.on && strict) website = strictly(net.sources)
    else if (net.on && !limited) website = { decision: 'allow', sources: net.sources, confidence: 'known', sandboxed: box.kind === 'box', reason: box.kind === 'none' ? 'There is no sandbox, so commands can reach any site.' : 'Commands in the sandbox can use the network.' }
    else website = guess(escalate(limited && net.on ? [...net.sources, files.networkProxy!.source] : net.sources), box.guessed)
    add('network', 'send', own('Any website'), website)

    const search = files.search
    const searches = limits.searches
    const mode = search?.value ?? (box.kind === 'none' ? 'live' : 'cached')
    const searchVerdict: Verdict = files.broken ? unsure(box.why, [])
      : mode === 'disabled' ? { decision: 'deny', sources: [search!.source], confidence: 'known', reason: 'Web search is turned off.' }
      : searches && !searches.value.includes(own(mode)) ? (searches.value.length ? unsure('Your organisation limits web search, so Codex picks another setting.', [searches.source, ...(search ? [search.source] : [])]) : { decision: 'deny', sources: [searches.source], confidence: 'known', reason: 'Your organisation turned web search off.' })
      : { decision: 'allow', sources: search ? [search.source] : [], confidence: 'known', reason: mode === 'live' ? 'Web search reads live pages without asking.' : 'Web search uses a saved copy of the web, without asking.' }
    add('network', 'read', own('Web search'), searchVerdict)
    for (const d of net.on && box.kind === 'box' ? profileDomains : []) {
      if (d.name === '*') continue
      add('network', 'send', d.name, d.allow ? (strict ? strictly([d.source]) : { decision: 'allow', sources: [d.source], confidence: 'known', sandboxed: true, reason: 'The profile allows this site.' }) : { decision: 'deny', sources: [d.source], confidence: 'known', reason: 'The profile blocks this site.' })
    }

    // --- MCP servers ---
    const servers: ServerFact[] = []
    for (const s of files.servers) {
      const forMode = (mode: { value: Safe; source: Source } | null): Verdict => {
        const sources = mode ? [mode.source, s.source] : [s.source]
        if (mode?.value === 'approve') return { decision: 'allow', sources, confidence: 'known', reason: 'Its tools are approved in advance.' }
        if (mode?.value === 'prompt' || mode?.value === 'writes') {
          const v = escalate([], 'mcp_elicitations')
          const reason = mode.value === 'writes' ? 'Tools that change things ask first. Tools that only read do not.' : 'Its tools ask first.'
          if (v.decision === 'ask') return { ...v, sources, reason }
          return approval?.value === 'never' ? unsure('This server is set to ask, but Codex is set never to ask.', [...sources, approval.source]) : { ...v, sources: [...sources, ...v.sources] }
        }
        return unsure('Codex decides for each tool, using what the server says about it.', sources)
      }
      let v = files.broken ? unsure(box.why, [s.source]) : forMode(s.mode)
      if (s.enabled && !s.enabled.value) v = { decision: 'deny', sources: [s.enabled.source, s.source], confidence: 'known', reason: 'This server is switched off.' }
      else if (limits.servers && (s.key === null || !limits.servers.value.has(s.key))) v = { decision: 'deny', sources: [limits.servers.source, s.source], confidence: 'known', reason: 'Your organisation only allows other servers.' }
      add('mcp', 'use', s.name, v)
      servers.push({ name: s.name, grant: grantId(AGENT, 'mcp', 'use', s.name), active: v.decision !== 'deny', source: s.source, pkg: s.pkg, secrets: s.secrets })
      if (v.decision === 'deny' || files.broken) continue
      for (const t of s.offTools) add('mcp', 'use', own(`${s.name}: ${t.name}`), { decision: 'deny', sources: [t.source], confidence: 'known', reason: 'This tool is switched off.' })
      for (const t of s.tools) {
        const off = s.onlyTools && !s.onlyTools.value.has(t.name) && t.name !== HIDDEN
        add('mcp', 'use', own(`${s.name}: ${t.name}`), off ? { decision: 'deny', sources: [s.onlyTools!.source, t.mode.source], confidence: 'known', reason: 'This tool is not in the list of tools that are switched on.' } : forMode(t.mode))
      }
    }

    // --- Past sessions ---
    const roots = [...files.roots.map((r) => r.full), ...[...files.profiles.values()].flatMap((p) => p.roots.map((r) => r.value as string))].filter((r) => r !== null && !isInside(ctx, r, ctx.project)) as string[]
    const secretAt = (file: string) => places.find((p) => p.files.some((f) => normal(ctx, f) === normal(ctx, file)) || (p.target === '.env' ? isInside(ctx, file, ctx.project) && /^\.env(\.|$)/i.test(path.basename(file)) : isInside(ctx, file, p.folder)))
    /** The grants that one use falls under. */
    function usedBy(use: Use): [string, true | 'maybe'][] {
      return grants.flatMap((g) => {
        const ran = under(g, use)
        return ran ? [[g.id, ran] as [string, true | 'maybe']] : []
      })
    }
    function under(g: Grant, use: Use): boolean | 'maybe' {
      if (g.kind === 'command') return use.kind === 'command' && (g.target === 'Any shell command' || ranRule(g, use))
      if (g.kind === 'network') return g.action === 'read' && use.kind === 'search'
      if (g.kind === 'mcp') {
        if (use.kind !== 'mcp') return false
        const server = files.servers.find((s) => g.target === s.name || g.target.startsWith(`${s.name}: `))
        // Its name is hidden, so it could be any of them.
        if (!server?.key) return 'maybe'
        if (!use.name.startsWith(`mcp__${server.key}__`)) return false
        if (g.target === server.name) return true
        const tool = g.target.slice(server.name.length + 2)
        return use.name === `mcp__${server.key}__${tool}` || (!/^[\w-]+$/.test(tool) && 'maybe')
      }
      if (use.kind !== 'read' && use.kind !== 'write') return false
      if (g.kind === 'secret') return use.kind === 'read' && secretAt(use.path)?.target === g.target
      if (use.kind !== g.action || (use.kind === 'read' && secretAt(use.path))) return false
      if (g.target === 'Project files') return isInside(ctx, use.path, ctx.project)
      // Extra folders have a row of their own, but only for changes.
      if (g.target === 'Files outside the project') return !isInside(ctx, use.path, ctx.project) && !(use.kind === 'write' && roots.some((r) => isInside(ctx, use.path, r)))
      // A folder or a pattern from your settings. Its text may be shortened here, so this only rules it out when nothing could match.
      return 'maybe'
    }
    function ranRule(g: Grant, use: Use & { kind: 'command' }): boolean | 'maybe' {
      const rules = files.rules.filter((r) => (r.pattern ? `${r.text} *` : `(hidden command: ${r.source.file}, line ${r.source.line})`) === g.target)
      const answers = rules.map((r) => ranUnderRule(r, use))
      return answers.includes(true) || (answers.includes('maybe') && 'maybe')
    }

    // --- Fixes ---
    const swap = (vals: { source: Source }[], line: string | null): Change[] => vals.map((v, i) => ({ file: v.source.file, line: v.source.line, remove: v.source.says, add: line !== null && i === 0 ? [own(line)] : [] }))
    const fix = (title: string, text: string, changes: Change[]): Fix => {
      const places = new Set(changes.filter((c) => c.remove).map((c) => c.file)).size
      const managed = changes.some((c) => c.remove && files.sandboxModes.concat(files.defaults, files.approvals).some((v) => v.source.scope === 'managed' && v.source.file === c.file))
      return { title: own(title), text: own(`${places > 1 ? 'More than one file sets this, so change them all. ' : ''}${text}${managed ? ' Your organisation set part of this, so ask them to change it.' : ''}`), changes }
    }
    const boxOn = (): Change[] => [
      ...swap(files.sandboxModes.filter((v) => v.value === 'danger-full-access'), 'sandbox_mode = "workspace-write"'),
      ...(useProfiles ? swap(files.defaults.filter((v) => v.value === ':danger-full-access'), 'default_permissions = ":workspace"') : []),
    ]
    /** What happens to anything the sandbox doesn't allow, as the settings stand. */
    const beyond = (asked: string, refused: string): string => {
      const { decision } = escalate([])
      return decision === 'ask' ? `Codex will ask before ${asked}.` : decision === 'deny' ? `Codex will refuse to ${refused}, because it is set not to ask.` : `Another setting decides whether Codex can ${refused}.`
    }
    const dropRules = (rules: PrefixRule[]): Change[] => swap(rules, null)

    /** Do other rules decide all of this already? Each choice of words counts, because separate rules can cover them. */
    function settled(pattern: string[][], others: PrefixRule[]): boolean {
      const small = (p: string[][]) => p.map((step) => step.map((w) => w.toLowerCase()))
      // Without knowing which letters count as the same, another rule might cover it.
      if (others.some((r) => r.canonical && !isAscii([pattern, r.pattern ?? []].flat(2).join('')))) return true
      let choices: string[][][] = [[]]
      for (const step of small(pattern)) {
        choices = choices.flatMap((c) => step.map((w) => [...c, [w]]))
        // Too many to check, so don't offer it.
        if (choices.length > 256) return true
      }
      // Without a rule for its full path, Codex goes by the program's name alone.
      const named = ([first, ...rest]: string[][]) => [[first![0]!.replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|com)$/, '')], ...rest]
      return choices.every((c) => others.some((r) => r.pattern === null || [c, named(c)].some((x) => covers({ ...r, pattern: small(r.pattern!) }, x))))
    }

    /** Takes one unused thing away. Null when no single setting gives it. */
    function remove(id: string): Fix | null {
      const g = grants.find((x) => x.id === id)!
      const mine = (sources: Source[]) => !files.broken && sources.every((s) => s.scope !== 'managed')
      if (g.kind === 'command' && g.target !== 'Any shell command') {
        const same = files.rules.filter((r) => r.decision === 'allow' && r.pattern && `${r.text} *` === g.target)
        // Without a sandbox, or with a wider rule, it would still run without asking.
        if (!same.length || free || strict || box.kind !== 'box' || !mine(same.map((r) => r.source)) || settled(same[0]!.pattern!, files.rules.filter((r) => !same.includes(r)))) return null
        const { decision } = escalate([])
        return fix("Take it out if you don't need it", `Codex will run this inside the sandbox${decision === 'ask' ? ', and ask if it needs more' : decision === 'deny' ? ', and refuse if it needs more' : ''}.`, dropRules(same))
      }
      if (g.kind === 'network' && g.action === 'read') {
        const line = 'web_search = "disabled"'
        if (!mine(files.search ? [files.search.source] : [])) return null
        return fix("Turn web search off if you don't need it", 'Codex can\'t search the web until you turn it on again.', files.search ? swap([files.search], line) : [{ file: files.userFile, line: null, remove: null, add: [own(line)], where: own('at the top') }])
      }
      if (g.kind === 'mcp') {
        const server = files.servers.find((s) => s.name === g.target && s.mode?.value === 'approve')
        const tools = files.servers.flatMap((s) => s.tools.map((t) => ({ name: `${s.name}: ${t.name}`, mode: t.mode })))
        const mode = server ? server.mode! : tools.find((t) => t.name === g.target && t.mode.value === 'approve')?.mode
        // With every tool switched off already, asking changes nothing.
        if (server?.onlyTools && [...server.onlyTools.value].every((t) => server.offTools.some((o) => o.name === t))) return null
        // A tool with a setting of its own doesn't follow the server's.
        if (!mode || !mine([mode.source]) || (server && server.tools.length > 0) || escalate([], 'mcp_elicitations').decision !== 'ask' || !mode.source.says.endsWith('"approve"')) return null
        return fix("Make it ask if you don't need it often", 'Codex will ask before it uses this.', swap([mode], `${mode.source.says.slice(0, -'"approve"'.length)}"prompt"`))
      }
      return null
    }

    const isEnv = (target: Safe) => target === '.env'
    const denyLine = (target: Safe) => (isEnv(target) ? '"**/.env*" = "deny"' : `"${target}" = "deny"`)

    /** Adds a block to the profile in use, and takes out entries that would beat it. */
    function denyIn(p: Profile, target: Safe): Change[] {
      const { file, line } = p.line
      const [base, sub] = isEnv(target) ? [':workspace_roots', '**/.env*'] : [target as string, '.']
      const here = p.entries.filter((e) => e.source.file === file)
      const isText = (e: PathEntry) => e.base !== null && e.source.says.startsWith(`"${e.base}" = `)
      const change = (e: PathEntry, add: string[]): Change => ({ file: e.source.file, line: e.source.line, remove: e.source.says, add: add.map(own) })
      const put = (table: string, exists: boolean, add: string[]): Change => ({ file, line, remove: null, add: add.map(own), where: own(`${exists ? 'inside' : 'in a new'} [permissions.${tomlKey(p.name)}.${table}]${exists ? '' : ' table'}`) })

      const weigh = (from: string | null, below: string, at: string) => (from === null ? 0 : matches(from === ':workspace_roots' ? ctx.project : from, below, at))
      const held = places.find((x) => x.target === target)!.files
      const stronger = [...files.profiles.values()].filter((x) => inUse(x.name)).flatMap((x) => x.entries)
        .filter((e) => e.access !== 'deny' && !(e.base === base && e.sub === sub) && held.some((f) => weigh(e.base, e.sub, f) > weigh(base, sub, f)))
      const out = stronger.map((e) => change(e, []))

      const same = here.find((e) => e.base === base && e.sub === sub)
      if (same?.access === 'deny') return out
      if (same) return [...out, change(same, [isText(same) || isEnv(target) ? denyLine(target) : '"." = "deny"'])]
      const siblings = here.filter((e) => e.base === base)
      const table = `filesystem."${base}"`
      // The same name can't be both one line and a table.
      const text = siblings.find(isText)
      if (text) return [...out, change(text, []), put(table, false, [`"." = "${text.access}"`, denyLine(target)])]
      if (siblings.length > 0 || isEnv(target)) return [...out, put(table, siblings.length > 0, [isEnv(target) ? denyLine(target) : '"." = "deny"'])]
      return [...out, put('filesystem', here.some(isText), [denyLine(target)])]
    }

    /** Swaps the sandbox setting for a profile that allows no more, here or in other projects. */
    function newProfile(target: Safe): { note: string; changes: Change[] } {
      const winner = useProfiles ? files.defaults[0] : legacy
      const equal = (v: string) => (/^:?read-only$/.test(v) ? ':read-only' : ':workspace')
      // With nothing set, Codex decides by folder. Only this project's own file can keep
      // editing on here without turning it on in folders you haven't trusted.
      const ownFile = !winner && trust?.value === 'trusted' ? files.ownFile : null
      const file = winner?.source.file ?? ownFile ?? files.userFile
      const parent = winner ? equal(winner.value) : ownFile ? ':workspace' : ':read-only'
      const names = [...files.profiles.values()].map((p) => p.name as string)
      let name = 'safer'
      for (let i = 2; names.includes(name); i++) name = `safer-${i}`

      const modes = files.sandboxModes
      const chosen = `default_permissions = "${name}"`
      const rank = (f: Safe) => files.order.indexOf(f)
      // Defaults that slept under the old setting must not wake up.
      const waking = files.defaults.filter((d) => d !== winner && (modes.some((m) => m.source.file === d.source.file) || (winner && rank(d.source.file) < rank(winner.source.file))))
      const note = [
        winner ? 'This swaps your sandbox setting for a permission profile, which is newer and can block single folders.' : 'This adds a permission profile, which can block single folders.',
        winner ? '' : ownFile ? 'It goes in this project\'s file, so your other projects stay as they are.' : `It goes in your own file and keeps Codex read-only, so in every project ${escalate([]).decision === 'deny' ? 'it won\'t edit files' : 'it needs your OK to edit files'}.`,
        !useProfiles && (files.networks.some((n) => n.value) || files.roots.length) ? 'Extra folders and network access you had turned on stop working.' : '',
        limits.profiles ? 'Your organisation chooses which profiles are allowed, so ask them to add this one.' : '',
      ].filter(Boolean).join(' ')
      return {
        note,
        changes: [
          ...(winner ? swap([winner], chosen) : []),
          ...modes.filter((m) => m !== winner).flatMap((m) => swap([m], `default_permissions = "${equal(m.value)}"`)),
          ...swap(waking, null),
          ...(winner ? [] : [{ file, line: null, remove: null, add: [own(chosen)], where: own('at the top') }]),
          { file, line: null, remove: null, add: [own(`[permissions.${name}]`), own(`extends = "${parent}"`), own(`[permissions.${name}.filesystem${isEnv(target) ? '.":workspace_roots"' : ''}]`), own(denyLine(target))], where: own('at the end') },
        ],
      }
    }

    return {
      summary: { id: AGENT, name: own('Codex'), found: files.found, lookedIn: files.lookedIn },
      grants: files.found ? grants : [],
      facts: {
        servers,
        project: files.projectSources.length ? { sources: files.projectSources, active: trust?.value === 'trusted', changes: files.projectChanges } : null,
        unattended: box.kind === 'none' && approval?.value === 'never' ? [...box.sources, approval.source] : null,
      },
      fixes: {
        anyCommand() {
          const reads = box.kind === 'box' && box.reach(inside).access !== 'write'
          const online = useProfiles ? box.kind === 'box' && box.network.on : files.networks[0]?.value === true && !reads
          const change = reads ? 'they can\'t change files' : `they can only change the project${(useProfiles ? box.kind === 'box' : files.roots.length > 0) ? ' and folders you added' : ''}`
          return fix(box.kind === 'none' ? 'Turn the sandbox back on' : 'Remove the rules that skip the sandbox', `Commands still run without asking inside the sandbox, but ${change}${online ? '. They can still use the network' : ' or use the network'}. They can still read most of your files.`, [...boxOn(), ...dropRules(launchers)])
        },
        website: () => {
          const profileNets = useProfiles ? [...files.profiles.values()].filter((p) => inUse(p.name) && p.network?.value).map((p) => p.network!) : []
          return fix('Turn off network access for commands', `${beyond('a command goes online', 'let a command go online')} Web search and MCP servers still work.`, [...boxOn(), ...(useProfiles ? swap(profileNets, 'enabled = false') : swap(files.networks.filter((n) => n.value), 'network_access = false')), ...dropRules([...launchers, ...senders])])
        },
        secret(target) {
          const text = weakWindows ? 'Your Windows sandbox setting can\'t fully block single files, so TraceGuard will say "Can\'t tell" after this.' : 'Commands in the sandbox can\'t open it. A command you approve to run outside the sandbox still could.'
          const existing = useProfiles ? [...files.profiles.values()].find((p) => p.name === files.defaults[0]?.value) : undefined
          return fix(`Block ${target}`, existing ? text : `${text} ${newProfile(target).note}`, [...dropRules(launchers), ...(existing ? denyIn(existing, target) : newProfile(target).changes)])
        },
        writeOutside() {
          const wide = useProfiles ? [...files.profiles.values()].filter((p) => inUse(p.name)).flatMap((p) => [...p.entries.filter((e) => e.access === 'write' && e.base !== ':workspace_roots' && !e.base?.startsWith(':tmp') && e.base !== ':slash_tmp'), ...p.roots]) : files.roots
          return fix('Keep changes inside the project', `${beyond('changing files elsewhere', 'change files elsewhere')} Temporary folders stay writable.`, [...boxOn(), ...swap(wide, null), ...dropRules(launchers)])
        },
        // Turning questions back on too would let it ask for things it is now refused.
        unattended: () => fix('Turn the sandbox back on', 'Codex will work inside the project and refuse to go further, because it is still set not to ask. This won\'t stop you from starting it with a flag that skips the sandbox.', boxOn()),
      },
      problems: files.problems,
      usage: { read: readCodexSessions, match: usedBy, remove, narrow: () => null },
      cannotSee: [
        'Flags you start Codex with, such as --yolo, --sandbox or --profile.',
        'Choices made during a session, such as approving one command.',
        'Settings your organisation sends from the cloud or through device management.',
        'The Codex desktop app may let a second AI answer requests instead of you.',
        'Plugins, skills and connected apps.',
      ].map(own),
    }
  },
}

function unique(items: Source[]): Source[] {
  const seen = new Set<string>()
  return items.filter((s) => {
    const key = `${s.file}:${s.line}:${s.says}`
    return seen.has(key) ? false : (seen.add(key), true)
  })
}
