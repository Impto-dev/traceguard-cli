// Decides when the double-click version should stop. Nobody sees it running, so it must never be left behind.

/** In seconds. */
export const LIMITS = {
  /** After the last tab closes. Long enough for a refresh. */
  closed: 8,
  /** When no tab ever opened, such as when the browser failed to start. */
  never: 120,
  /** Browsers put background tabs to sleep, and a crash looks the same. So wait a working day. */
  silent: 8 * 60 * 60,
}

export type TabState = 'open' | 'here' | 'close'
export const TAB_STATES: readonly unknown[] = ['open', 'here', 'close'] satisfies TabState[]

export class Lifetime {
  readonly #tabs = new Map<string, number>()
  readonly #closed = new Set<string>()
  readonly #stop: () => void
  // Counts seconds spent awake. A clock would jump when the computer sleeps, and close tabs that are still open.
  #now = 0
  #emptySince = 0
  #opened = false
  #done = false

  constructor(stop: () => void) {
    this.#stop = stop
  }

  tab(id: string, state: TabState): void {
    if (state === 'close') {
      this.#tabs.delete(id)
      this.#closed.add(id)
    } else if (state === 'open' || !this.#closed.has(id)) {
      this.#closed.delete(id)
      this.#tabs.set(id, this.#now)
      this.#opened = true
    }
    if (this.#tabs.size === 0) this.#emptySince = this.#now
  }

  /** Call once a second. */
  tick(): void {
    this.#now++
    for (const [id, seen] of this.#tabs) {
      if (this.#now - seen <= LIMITS.silent) continue
      this.#tabs.delete(id)
      if (this.#tabs.size === 0) this.#emptySince = this.#now
    }
    if (this.#tabs.size === 0 && this.#now - this.#emptySince >= (this.#opened ? LIMITS.closed : LIMITS.never)) this.stop()
  }

  stop(): void {
    if (this.#done) return
    this.#done = true
    this.#stop()
  }
}
