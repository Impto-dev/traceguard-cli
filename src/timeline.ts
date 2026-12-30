// What an agent did in each past session, in order. Unlike the Used tab, this shows commands and file names,
// so everything goes through the same hiding as settings first.
import { knownIn, splitCommand } from './commands.ts'
import { isInside, normal, show, type ScanContext } from './context.ts'
import type { Session, Step, Timeline } from './model.ts'
import type { AgentScan } from './adapters/types.ts'
import { secretPlaces } from './adapters/secrets.ts'
import { isSecretFile } from './reader.ts'
import { HIDDEN, own, safeText } from './safe.ts'
import { MOST_TIME, type Use } from './sessions.ts'
import { DAYS } from './used.ts'

/** The newest ones. More would only make the page slow. */
const MOST_SESSIONS = 20
/** In each session. The counts go on after this. */
const MOST_STEPS = 500
/** In all sessions together. */
const MOST_KEPT = 50_000
/** Longer commands are not worth reading, and checking them for secrets takes too long. */
const LONGEST_COMMAND = 2000

const SENDS = /^(curl|wget|http|https|xh|nc|ncat|netcat|scp|sftp|ftp|ssh|rsync|invoke-webrequest|invoke-restmethod|iwr|irm)(\.exe)?$/i
/** A command that opens a file which usually holds secrets. Only naming one, such as in a search, isn't enough. Examples hold none. */
const READS_SECRET = /(?:^|[\s;|&(])(?:cat|bat|less|more|head|tail|type|gc|get-content|source|\.|cp|copy|copy-item|scp|base64|xxd|strings|openssl)\s(?:[^;|&\n]{0,300}[\s"'=/\\])?(?:\.env(\.(?!example\b|sample\b|template\b|dist\b)[\w.-]+)?(?![\w.-])|\.aws[/\\]credentials\b|id_(rsa|ed25519|ecdsa|dsa)\b(?!\.pub)|[\w./\\~-]{1,200}\.(pem|pfx|p12|ppk)\b)/i

/** Reads past sessions. Call it only when someone asks. */
export function timelineOf(ctx: ScanContext, scans: AgentScan[], now = new Date(), mostTime = MOST_TIME): Timeline {
  const start = performance.now()
  const since = new Date(now.getTime() - DAYS * 24 * 60 * 60 * 1000)
  const places = secretPlaces(ctx)
  const all = new Map<string, Session & { special: Step[] }>()
  let kept = 0
  let blind = false

  for (const scan of scans) {
    if (!scan.summary.found || !scan.usage) continue
    const agent = scan.summary.id
    const add = (use: Use, at: Date, outcome: Step['outcome'], id: string) => {
      const key = `${agent} ${id}`
      const time = at.toISOString()
      let s = all.get(key)
      if (!s) all.set(key, (s = { agent, start: time, end: time, counts: { read: 0, write: 0, command: 0, online: 0, mcp: 0 }, steps: [], special: [], left: 0, gaps: false }))
      if (time < s.start) s.start = time
      if (time > s.end) s.end = time
      if (use.kind === 'command' && use.text === null) return void (s.gaps = true)
      const step = { at: time, outcome, ...describe(ctx, use) }
      if (outcome !== 'refused') s.counts[step.kind]++
      const stands = outcome === 'refused' || step.secret || step.outside || step.sends || step.kind === 'online'
      const list = stands ? s.special : s.steps
      if (list.length >= MOST_STEPS || kept >= MOST_KEPT) return void s.left++
      list.push(step)
      kept++
    }
    // The agents share one time limit.
    const left = Math.max(0, mostTime - (performance.now() - start))
    const read = scan.usage.read(ctx, since, now, (use, at, sure, id) => add(use, at, sure ? 'done' : 'unclear', id), left, (use, at, id) => add(use, at, 'refused', id))
    blind ||= read.blind
  }
  const newest = [...all.values()].sort((a, b) => (a.end < b.end ? 1 : -1))
  const sessions = newest.slice(0, MOST_SESSIONS).map(({ special, steps, ...s }): Session => ({ ...s, steps: [...special, ...steps].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)) }))
  return { days: DAYS, sessions, older: newest.length - sessions.length, blind }

  function describe(ctx: ScanContext, use: Use): Omit<Step, 'at' | 'outcome'> {
    if (use.kind === 'search') return { kind: 'online', what: own('Web search') }
    if (use.kind === 'site') return { kind: 'online', what: safeText(use.domain) }
    if (use.kind === 'mcp') return { kind: 'mcp', what: safeText(use.name.replace(/^mcp__/, '').replace(/__/, ': ').replace(/: $/, '')) }
    if (use.kind === 'command') {
      const text = use.text!
      const without = (why: string) => own(`(${[knownIn(text).join(', '), why].filter(Boolean).join(': ')})`)
      if (text.length > LONGEST_COMMAND) return { kind: 'command', what: without('long command, not shown') }
      const what = safeText(text.replace(/\s+/g, ' ').trim())
      return {
        kind: 'command', what: what === HIDDEN ? without('hidden, it may hold a secret') : what,
        ...(READS_SECRET.test(text) ? { secret: true as const } : {}),
        ...((splitCommand(text, use.tool)?.map((p) => p.text) ?? [text]).some((p) => SENDS.test(p.split(/\s/, 1)[0]!.replace(/^.*[\\/]/, ''))) ? { sends: true as const } : {}),
      }
    }
    const outside = !isInside(ctx, use.path, ctx.project)
    // A search looks at names, or at many files. It isn't the same as opening one.
    const secret = use.kind === 'read' && !use.search && (isSecretFile(use.path) || places.some((p) => p.files.some((f) => normal(ctx, f) === normal(ctx, use.path))))
    return { kind: use.kind, what: normal(ctx, use.path) === normal(ctx, ctx.project) ? own('The project folder') : show(ctx, use.path), ...(outside ? { outside: true as const } : {}), ...(secret ? { secret: true as const } : {}) }
  }
}
