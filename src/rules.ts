// The eight risk rules. They only look at grants and facts, so they work for any agent.
import type { AgentScan } from './adapters/types.ts'
import type { Finding, Fix, Grant, Source } from './model.ts'
import { own, type Safe } from './safe.ts'

const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)
const an = (word: string) => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`)

export function findRisks(scan: AgentScan): Finding[] {
  const { grants, facts, fixes } = scan
  const agent = scan.summary.id
  const name = scan.summary.name
  const out: Finding[] = []
  const add = (rule: Finding['rule'], key: string, title: string, reason: string, sources: Source[], fix: Fix, turnsRed: Grant[] | string[] = []) =>
    out.push({
      id: `${agent}:${rule}${key ? `:${key}` : ''}`, rule, level: rule <= 4 ? 'high' : 'medium', agent, title: own(title), reason: own(reason), sources: unique(sources), fix,
      guessed: turnsRed.some((g) => typeof g !== 'string' && g.confidence === 'guessed'),
      grants: turnsRed.map((g) => (typeof g === 'string' ? g : g.id)),
    })
  const free = (g: Grant | undefined): g is Grant => g?.decision === 'allow'
  const row = (target: string, action: string) => grants.find((g) => g.target === target && g.action === action)

  const secrets = grants.filter((g) => g.kind === 'secret' && g.present === true && free(g))
  const website = row('Any website', 'send')
  const command = row('Any shell command', 'run')

  // 1. "Any website" covers both reading untrusted pages and sending data out.
  if (secrets.length > 0 && free(website)) {
    add(1, '', `${name} can read secrets and send them anywhere`,
      `It can read ${list(secrets.map((s) => s.target))} and open any website without asking. A web page could trick it into sending them out.`,
      [...website.sources, ...secrets.flatMap((s) => s.sources)], fixes.website(), [website, ...secrets])
  }
  // 2. Commands that stay in a sandbox are the agent working as intended.
  if (free(command) && !command.sandboxed) {
    add(2, '', `${name} can run any command without asking`, `${command.reason} One bad instruction could change or delete your files.`, command.sources, fixes.anyCommand(), [command])
  }
  // 3.
  if (facts.unattended) {
    add(3, '', `${name} never asks and has no sandbox`, 'Approvals and the sandbox are both off, so nothing stops a mistake.', facts.unattended, fixes.unattended(), command ? [command] : [])
  }
  // 4. A written-out secret is a risk even while the server is off.
  for (const server of facts.servers) {
    if (server.secrets.length === 0) continue
    const what = [...new Set(server.secrets.map((s) => s.type))]
    add(4, server.name, `The ${server.name} server has ${an(list(what))} in its config`,
      `Anyone or anything that can read the file can use it. Found in ${list(server.secrets.map((s) => s.where))}. The value is hidden.`,
      server.secrets.map((s) => s.source),
      { ...(server.secretFix ?? { title: own(`Move the ${server.name} secret to an environment variable`), text: own('Then make a new one and cancel the old one. This doesn\'t remove it from backups or git history.') }), changes: server.secrets.flatMap((s) => s.changes) },
      server.active ? [server.grant] : [])
  }
  // 5.
  if (facts.project) {
    const { active, sources, changes } = facts.project
    add(5, '', `Files in this project change what ${name} can do`,
      active ? 'These settings came with the project, not from you. Anyone who can change the project can change them.' : 'These settings came with the project. They have no effect until you trust it.',
      sources,
      changes.length === 0
        ? { title: own('Check these lines yourself'), text: own(`TraceGuard has no change to suggest. These lines also limit ${name}, so removing them could give it more access.`), changes }
        : { title: own('Check these lines and remove any you don\'t need'), text: own(`This doesn't stop a later change to the project from adding them back.${changes.length < sources.length ? ` Lines that also limit ${name} are left alone.` : ''}`), changes })
  }
  // 6.
  for (const server of facts.servers) {
    if (!server.active || !server.pkg || server.pkg.pinned) continue
    add(6, server.name, `The ${server.name} server can change without you noticing`,
      `It runs ${server.pkg.name} without a fixed version. A bad release could run on your computer straight away.`, [server.pkg.source],
      { title: own(`Fix the version of the ${server.name} server`), text: own('Use a version you have checked in place of 1.2.3. The packages it depends on can still change.'), changes: [server.pkg.change] }, [server.grant])
  }
  // 7.
  for (const s of secrets) {
    add(7, s.target, `${name} can read ${s.target}`, s.reason, s.sources, fixes.secret(s.target), [s])
  }
  // 8.
  const outside = grants.filter((g) => g.kind === 'file' && g.action === 'write' && free(g) && (g.target === 'Files outside the project' || isOutside(g.target)))
  if (outside.length > 0) {
    const whole = outside.find((g) => g.target === 'Files outside the project')
    add(8, '', `${name} can change files outside this project`, whole ? `${whole.reason} That includes your other projects.` : `It can change ${list(outside.map((g) => g.target))} without asking.`,
      outside.flatMap((g) => g.sources), fixes.writeOutside(), outside)
  }
  // Fixes for the same lines, or that add the same block, can't both be made from one report.
  const spots = (f: Finding) => f.fix.changes.filter((c) => c.where !== 'at the end of "deny"').map((c) => `${c.file}:${c.line}:${c.remove ?? c.where}`)
  const clash = (a: Finding, b: Finding) => a !== b && spots(a).some((s) => spots(b).includes(s))
  return out.map((f) => (out.some((o) => clash(f, o)) ? { ...f, fix: { ...f.fix, text: own(`${f.fix.text} Scan again before you use another fix, because some change the same lines.`) } } : f))
}

/** Folders outside the project are shown from the home folder or as full paths. */
const isOutside = (target: Safe) => /^(~|\/|[a-z]:\/|\\\\|\.\.\/)/i.test(target.replaceAll('\\', '/'))

function unique(items: Source[]): Source[] {
  const seen = new Set<string>()
  return items.filter((s) => {
    const key = `${s.file}:${s.line}:${s.says}`
    return seen.has(key) ? false : (seen.add(key), true)
  })
}
