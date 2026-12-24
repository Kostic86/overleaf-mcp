// The bar at the top of all pages: back to Overleaf, the switch between the
// own keys and the admin pages, and light or dark. On the admin pages a
// second row lists their sections.

import { t } from './i18n.js'
import { themeButton } from './theme.js'

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

export const HEADER_STYLE = `
  header { background: var(--header); color: var(--header-text); }
  header .bar, header .sections { max-width: 1240px; margin: 0 auto; padding: 0 24px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }
  header .bar { padding-block: 12px; }
  header a, header button { color: var(--header-text); font: inherit; font-size: 15px; line-height: 1.3; text-decoration: none; cursor: pointer; }
  header .bar a, header .bar button { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 7px 14px; background: var(--header-button); border: 1px solid var(--header-line); border-radius: 8px; }
  header a:hover, header button:hover { background: var(--header-hover); }
  header :focus-visible { outline: 2px solid var(--header-text); outline-offset: 2px; }
  header .switch { display: flex; }
  header .switch a { border-radius: 0; }
  header .switch a + a { border-left: 0; }
  header .switch a:first-child { border-radius: 8px 0 0 8px; }
  header .switch a:last-child { border-radius: 0 8px 8px 0; }
  header .switch a:only-child { border-radius: 8px; }
  header .bar a[aria-current] { background: var(--header-text); border-color: var(--header-text); color: var(--header-active); font-weight: 600; }
  header .bar button.theme { min-width: 106px; justify-content: center; }
  header .who { margin-left: auto; padding-inline: 6px; font-size: 15px; overflow-wrap: anywhere; }
  header svg { width: 18px; height: 18px; flex: none; }
  header [hidden] { display: none; }
  header .rows { border-top: 1px solid var(--header-line); }
  header .sections { gap: 0 4px; }
  header .sections a { padding: 11px 12px 9px; border-bottom: 3px solid transparent; }
  header .sections a[aria-current] { border-bottom-color: var(--header-text); font-weight: 600; }
  header .sections .out { margin-left: auto; }
  @media (max-width: 640px) {
    header .bar, header .sections { padding-inline: 16px; }
    header .who { display: none; }
    header .bar button.theme { margin-left: auto; }
    header .switch { order: 1; flex: 1 0 100%; }
    header .switch a { flex: 1 1 auto; justify-content: center; text-align: center; padding-inline: 8px; }
    header .switch, header .switch a { min-width: 0; }
    header .sections { gap: 0; padding-inline: 6px; }
    header .sections a { padding: 8px 10px 6px; }
    header .sections .out { margin-left: 0; }
  }
`

const BACK = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4 3 10l5 6M3 10h14"/></svg>'

/** The areas this server offers a person: { tools, keys, admin }. */
export function offeredAreas(config, user) {
  return {
    tools: config.webTools !== false,
    keys: config.userKeys !== false,
    admin: Boolean(user.isAdmin) && config.adminPage !== false,
  }
}

/**
 * area: 'tools', 'keys' or 'admin', the page being shown; areas: see
 * offeredAreas. sections: [{ href, label, current }] of the area, with
 * translated labels.
 */
export function pageHeader({ area, name, areas, sections = [] }) {
  const tab = (href, label, current) => `<a href="${href}"${current ? ' aria-current="page"' : ''}>${label}</a>`
  const tabs = [
    areas.tools && tab('/mcp/tools', t('Werkzeuge'), area === 'tools'),
    areas.keys && tab('/mcp/keys', t('Meine Schlüssel'), area === 'keys'),
    areas.admin && tab('/mcp/admin/users', t('Verwaltung'), area === 'admin'),
  ].filter(Boolean)
  return `<header>
  <div class="bar">
    <a href="/project">${BACK}${t('Zu Overleaf')}</a>
    ${tabs.length > 1 ? `<nav class="switch" aria-label="${t('Bereich')}">${tabs.join('')}</nav>` : ''}
    <span class="who">${escapeHtml(name)}</span>
    ${themeButton()}
  </div>
  ${
    sections.length
      ? `<div class="rows"><nav class="sections" aria-label="${t('Seiten')}">${sections.map(s => tab(escapeHtml(s.href), escapeHtml(s.label), s.current)).join('')}${
          area === 'admin' ? `<a class="out" href="/admin" title="${t('Overleafs eigene Admin-Seite')}">Manage Site</a>` : ''
        }</nav></div>`
      : ''
  }
</header>`
}
