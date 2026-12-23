// /mcp/admin/log: what admins did on these pages.

import { randomBytes } from 'node:crypto'
import { escapeHtml, sendPage } from './keysPage.js'
import { BASE, addAdminNavItem, adminLogTable, layout } from './adminPage.js'
import { ADMIN_ACTIONS } from './adminLog.js'
import { N, t } from './i18n.js'

const MAX_SHOWN = 1000

addAdminNavItem({ key: 'log', href: `${BASE}/log`, label: N('Admin-Protokoll') })

export function renderAdminLogPage({ config, admin, entries, days, nonce }) {
  const options = Object.entries(ADMIN_ACTIONS)
    .map(([action, label]) => `<option value="${action}">${escapeHtml(t(label))}</option>`)
    .join('')
  const body = days
    ? `<div class="tools">
      <input type="search" id="filter" placeholder="${t('E-Mail oder Einzelheiten suchen')}" aria-label="${t('E-Mail oder Einzelheiten suchen')}">
      <select id="show" aria-label="${t('Aktion')}"><option value="all">${t('Alle Aktionen')}</option>${options}</select>
      <span class="count" id="count" aria-live="polite"></span>
    </div>
    ${adminLogTable(entries, config, { filterable: true })}
    <p class="muted small">${t('Was Admins auf diesen Seiten getan haben, die neuesten {max} Einträge. Einträge werden nach {days} Tagen gelöscht (<code>ADMIN_LOG_DAYS</code>). Was Admins unter „Manage Site“ in Overleaf selbst tun, steht hier nicht.', { max: MAX_SHOWN, days })}</p>`
    : `<p>${t('Das Protokoll ist abgeschaltet (<code>ADMIN_LOG_DAYS=0</code>).')}</p>`
  return layout({
    title: t('Admin-Protokoll'),
    admin,
    nonce,
    active: 'log',
    body: `<h1>${t('Admin-Protokoll')}</h1><section>${body}</section>`,
  })
}

/** Route for adminRouter's extraRoutes. */
export function adminLogRoutes({ config, adminLog }) {
  return router => {
    router.get('/log', async (req, res) => {
      const nonce = randomBytes(16).toString('base64')
      const entries = adminLog.enabled ? await adminLog.list({ limit: MAX_SHOWN }) : []
      sendPage(res, renderAdminLogPage({ config, admin: req.admin, entries, days: adminLog.days, nonce }), nonce)
    })
  }
}
