// Is there a newer Overleaf Community Edition? Asks for the version that the
// Overleaf Toolkit recommends, a small public file; nothing about this
// server is sent.

const SOURCE = 'https://raw.githubusercontent.com/overleaf/toolkit/HEAD/lib/config-seed/version'
export const UPGRADE_GUIDE = 'https://github.com/overleaf/toolkit/blob/master/doc/upgrading.md'

/** [6, 3, 4] from "6.3.4" or "6.3.4-with-texlive-20261201", else null. */
export function parseVersion(value) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?![\d.])/.exec(String(value || '').trim())
  return m ? m.slice(1).map(Number) : null
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

export async function fetchLatestVersion({ fetchFn = fetch } = {}) {
  const res = await fetchFn(SOURCE, { headers: { 'User-Agent': 'overleaf-mcp' }, signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = (await res.text()).trim()
  if (text.length > 40 || !parseVersion(text)) throw new Error('unexpected answer')
  return text
}

/**
 * Compare the installed with the latest version: { available, latest,
 * major, ownImage, notes }, or null if one of them is unknown.
 */
export function updateInfo(installed, latest) {
  const [mine, newest] = [parseVersion(installed), parseVersion(latest)]
  if (!mine || !newest) return null
  return {
    available: compare(newest, mine) > 0,
    latest,
    // Major versions can need steps by hand
    major: newest[0] > mine[0],
    // An own image, e.g. with more TeX packages, which an update replaces
    ownImage: /^\d+\.\d+\.\d+-(?!rc)/i.test(String(installed).trim()),
    notes: `https://docs.overleaf.com/on-premises/release-notes/release-notes-${newest[0]}.x.x`,
  }
}
