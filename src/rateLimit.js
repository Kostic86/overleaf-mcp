// Limits how often one key may call tools, so that an assistant stuck in a
// loop cannot keep the server busy. Counts are kept in memory: a restart
// starts them afresh.

const WINDOW_MS = 60 * 1000
const MAX_IDLE_ENTRIES = 1000

// Tools with their own, stricter limit on top of the general one
const COMPILING_TOOLS = new Set(['compile', 'create_diff_pdf'])

export class RateLimiter {
  /** Calls per minute and key; 0 means no limit. */
  constructor({ callsPerMinute = 60, compilesPerMinute = 10, now = Date.now } = {}) {
    this.limits = { calls: callsPerMinute, compiles: compilesPerMinute }
    this.now = now
    this.windows = new Map()
  }

  /**
   * Count a call. Returns null if it may run, else what was exceeded:
   * { limit, what, retryAfterSeconds, first }. first is true for the first
   * refusal after an allowed call, so that a loop fills the log only once.
   * Refused calls do not count, so waiting always helps.
   */
  take(id, tool) {
    const now = this.now()
    let entry = this.windows.get(id)
    if (!entry) {
      if (this.windows.size >= MAX_IDLE_ENTRIES) this._dropIdle(now)
      entry = { calls: [], compiles: [], refused: false }
      this.windows.set(id, entry)
    }
    const kinds = COMPILING_TOOLS.has(tool) ? ['compiles', 'calls'] : ['calls']
    for (const kind of kinds) {
      const times = entry[kind]
      while (times.length && times[0] <= now - WINDOW_MS) times.shift()
      const limit = this.limits[kind]
      if (limit > 0 && times.length >= limit) {
        const first = !entry.refused
        entry.refused = true
        return { limit, what: kind, retryAfterSeconds: Math.max(1, Math.ceil((times[0] + WINDOW_MS - now) / 1000)), first }
      }
    }
    for (const kind of kinds) if (this.limits[kind] > 0) entry[kind].push(now)
    entry.refused = false
    return null
  }

  _dropIdle(now) {
    for (const [id, entry] of this.windows) {
      const last = Math.max(entry.calls.at(-1) || 0, entry.compiles.at(-1) || 0)
      if (last <= now - WINDOW_MS) this.windows.delete(id)
    }
  }
}

/** What the assistant is told. */
export function limitMessage({ limit, what, retryAfterSeconds }) {
  const per = what === 'compiles' ? `${limit} compiles` : `${limit} calls`
  return (
    `Too many requests: this key may make ${per} per minute. Try again in ${retryAfterSeconds} seconds. ` +
    'If you are repeating the same step without progress, stop and tell the user instead.'
  )
}
