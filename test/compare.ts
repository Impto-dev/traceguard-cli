import type { Grant } from '../src/model.ts'

/** One line per grant, so a failing comparison is easy to read. */
export const lines = (grants: readonly Grant[]) =>
  grants
    .map((g) => `${g.kind}/${g.action} ${g.target}: ${g.decision} ${g.scope} ${g.confidence}${g.sandboxed ? ' sandboxed' : ''}${g.present === undefined ? '' : ` present=${g.present}`} [${g.sources.map((s) => `${s.file}:${s.line}/${s.scope}`).join(', ')}]`)
    .sort()
