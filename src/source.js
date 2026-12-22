// Where the pages link to the source code. The server is under the AGPL:
// whoever runs a changed version for others has to offer them its source,
// so set SOURCE_URL to the repository of your version.

import { readFileSync } from 'node:fs'
import { t } from './i18n.js'

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

export const DEFAULT_SOURCE_URL = 'https://github.com/Kostic86/overleaf-mcp'

export const VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8')
).version

export function sourceUrl(value) {
  if (value === undefined || value === '') return DEFAULT_SOURCE_URL
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('SOURCE_URL must be a URL, e.g. https://github.com/you/overleaf-mcp')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('SOURCE_URL must start with https:// or http://')
  }
  return url.href
}

export function sourceFooter(url = DEFAULT_SOURCE_URL) {
  return `<footer class="source">overleaf-mcp ${escapeHtml(VERSION)} · ${t('freie Software unter der <a href="https://www.gnu.org/licenses/agpl-3.0.html" rel="noopener">AGPL-3.0</a>')} · <a href="${escapeHtml(url)}" rel="noopener">${t('Quellcode')}</a> · ${t('nicht von Overleaf')}</footer>`
}
