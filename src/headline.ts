// The one sentence at the top of the report. It only says what the findings prove.
import type { AgentSummary, Finding, Headline } from './model.ts'
import { own, type Safe } from './safe.ts'

/** Which secret to name first, most costly to lose first. */
const SECRET_ORDER = ['~/.aws', '~/.config/gcloud', '~/AppData/Roaming/gcloud', '~/.azure', '~/.ssh', '~/.kube', '~/.config/gh', '~/AppData/Roaming/GitHub CLI', '.env']

export function makeHeadline(agents: AgentSummary[], findings: Finding[], phrases: ReadonlyMap<string, Safe>): Headline | null {
  const score = (id: string) => findings.filter((f) => f.agent === id).reduce((n, f) => n + (f.level === 'high' ? 100 : 1), 0)
  const agent = [...agents].sort((a, b) => score(b.id) - score(a.id))[0]
  if (!agent || score(agent.id) === 0) return null
  const mine = findings.filter((f) => f.agent === agent.id)
  const rule = (n: number) => mine.find((f) => f.rule === n)
  const secret = mine.filter((f) => f.rule === 7).map((f) => ({ f, target: f.id.slice(`${agent.id}:7:`.length) })).sort((a, b) => rank(a.target) - rank(b.target))[0]

  const parts: Headline['phrases'] = []
  const say = (text: string, f: Finding | undefined) => f && parts.length < 3 && parts.push({ text: own(text), finding: f.id })
  if (secret) say(phrases.get(secret.target) ?? 'read your secrets', secret.f)
  say('open any website', rule(1))
  say('run any command', rule(2))
  if (parts.length > 0) say('change files outside this project', rule(8))
  // Rules 3 and 4 don't fit this sentence. When one of them is the only high risk, it leads instead.
  const missed = (rule(3) ?? rule(4)) && !rule(1) && !rule(2)
  if (parts.length > 0 && !missed) {
    const why = rule(1) ? 'Together, these are enough to leak a key.'
      : rule(2) ? 'One bad instruction could change or delete your files.'
      : 'Anything it reads can be sent to its AI model.'
    return { agent: agent.id, before: own(`${agent.name} can `), phrases: parts, after: own(' without asking you.'), why: own(why) }
  }
  const only = rule(3) ?? rule(4) ?? rule(8) ?? rule(6) ?? rule(5)!
  const one = (before: string, text: string, why: string): Headline => ({ agent: agent.id, before: own(before), phrases: [{ text: own(text), finding: only.id }], after: own('.'), why: own(why) })
  switch (only.rule) {
    case 3:
      return one(`${agent.name} `, 'never asks and has no sandbox', 'Nothing stops it from making a mistake.')
    case 4:
      return one(`${agent.name} has `, 'a secret written in its settings', 'Anything that can read the file can use it.')
    case 8:
      return one(`${agent.name} can `, 'change files outside this project', 'That may be what you want. If not, here is how to limit it.')
    case 6:
      return one(`${agent.name} runs `, 'a server that can change without you noticing', 'A bad release could run on your computer straight away.')
    default:
      return one(`${agent.name} gets `, 'settings from files in this project', 'They came with the project, not from you.')
  }
}

function rank(target: string): number {
  const at = SECRET_ORDER.indexOf(target)
  return at === -1 ? SECRET_ORDER.length : at
}
