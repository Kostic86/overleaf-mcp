// /mcp/admin/templates: which projects are offered as templates.

import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { escapeHtml, formatDate, sendPage } from './keysPage.js'
import { BASE, addAdminNavItem, formToken, layout } from './adminPage.js'
import { MAX_DESCRIPTION, MAX_TITLE } from './templates.js'
import { N, t } from './i18n.js'

addAdminNavItem({ key: 'templates', href: `${BASE}/templates`, label: N('Vorlagen') })

/** A project id from an id or an Overleaf address, or null. */
export function projectIdFrom(input) {
  const m = /(?:^|\/project\/)([0-9a-f]{24})(?:$|[/?#])/i.exec(String(input || '').trim())
  return m ? m[1].toLowerCase() : null
}

export function renderTemplatesPage({ config, admin, templates, owners = new Map(), message, error, values = {}, nonce }) {
  const token = formToken(config, admin._id)
  const hidden = `<input type="hidden" name="form_token" value="${token}">`
  const cards = templates
    .map(x => {
      const owner = x.project && owners.get(String(x.project.owner_ref))
      const id = `<input type="hidden" name="project" value="${x.id}">`
      return `<section class="template">
      <h2>${escapeHtml(x.title)}</h2>
      <p class="muted small">${
        x.project
          ? `<a href="/project/${x.id}">${escapeHtml(x.project.name)}</a> · ${t('gehört {owner}', { owner: escapeHtml(owner?.email || '?') })} · ${t('geändert {date}', { date: escapeHtml(formatDate(x.project.lastUpdated, config)) })}`
          : `<span class="err-mark">${t('Das Projekt gibt es nicht mehr. Niemand sieht diese Vorlage.')}</span>`
      }</p>
      <form method="post" action="${BASE}/templates" class="stack">${hidden}${id}
        <label>${t('Name')} <input type="text" name="title" maxlength="${MAX_TITLE}" value="${escapeHtml(x.title)}" required></label>
        <label>${t('Beschreibung')} <input type="text" name="description" maxlength="${MAX_DESCRIPTION}" value="${escapeHtml(x.description)}"></label>
        <button type="submit">${t('Speichern')}</button>
      </form>
      <form method="post" action="${BASE}/templates/remove" data-confirm="${t('Diese Vorlage entfernen? Das Projekt selbst und alle Kopien bleiben.')}">${hidden}${id}
        <button type="submit" class="danger">${t('Vorlage entfernen')}</button>
      </form>
    </section>`
    })
    .join('')
  return layout({
    title: t('Vorlagen'),
    admin,
    nonce,
    active: 'templates',
    body: `<h1>${t('Vorlagen')}</h1>
  ${message ? `<div class="notice ok">${escapeHtml(message)}</div>` : ''}
  ${error ? `<div class="notice err">${escapeHtml(error)}</div>` : ''}
  <p class="muted">${t('Vorlagen sind normale Projekte, etwa für Abschlussarbeiten, Paper oder Briefe. Alle Nutzer können unter „Werkzeuge“ ein neues Projekt daraus anlegen oder ihren Assistenten darum bitten: „Leg ein Projekt aus der Vorlage Abschlussarbeit an.“ Änderst du das Projekt, bekommen neue Kopien den neuen Stand.')}</p>
  ${cards || `<section><p class="muted">${t('Noch keine Vorlagen.')}</p></section>`}
  <section>
    <h2>${t('Vorlage hinzufügen')}</h2>
    <form method="post" action="${BASE}/templates" class="stack">${hidden}<input type="hidden" name="new" value="1">
      <label>${t('Adresse oder ID des Projekts')} <input type="text" name="project" maxlength="300" placeholder="https://…/project/…" value="${escapeHtml(values.project || '')}" required></label>
      <label>${t('Name (leer: wie das Projekt)')} <input type="text" name="title" maxlength="${MAX_TITLE}" value="${escapeHtml(values.title || '')}"></label>
      <label>${t('Beschreibung')} <input type="text" name="description" maxlength="${MAX_DESCRIPTION}" placeholder="${t('Wofür die Vorlage gedacht ist')}" value="${escapeHtml(values.description || '')}"></label>
      <p class="muted small">${t('Alle Nutzer können den ganzen Inhalt der Vorlage kopieren und damit lesen. Nimm nichts Vertrauliches und kein fremdes Projekt ohne Absprache. Verlauf, Chat und Mitglieder werden nicht kopiert.')}</p>
      <button type="submit" class="primary">${t('Als Vorlage anbieten')}</button>
    </form>
  </section>`,
  })
}

/** Routes for adminRouter's extraRoutes. */
export function templateRoutes({ config, overleaf, templates, adminLog }) {
  return (router, { checkForm }) => {
    async function show(req, res, { status, ...extra } = {}) {
      const nonce = randomBytes(16).toString('base64')
      const list = await templates.list()
      const owners = await overleaf.getUsersById(list.filter(x => x.project).map(x => x.project.owner_ref))
      sendPage(res, renderTemplatesPage({ config, admin: req.admin, templates: list, owners, nonce, ...extra }), nonce, status)
    }

    async function log(req, action, ownerId, title) {
      const owner = ownerId && (await overleaf.getUser(ownerId))
      await adminLog.record({ admin: req.admin, action, target: owner || req.admin, detail: title })
    }

    router.get('/templates', async (req, res) => {
      const messages = { saved: t('Die Vorlage ist gespeichert.'), removed: t('Die Vorlage ist entfernt.') }
      await show(req, res, { message: messages[req.query.done] })
    })

    router.post('/templates', async (req, res) => {
      if (!checkForm(req, res)) return
      const id = projectIdFrom(req.body.project)
      const saved = id && (await templates.save(id, { title: req.body.title, description: req.body.description, admin: req.admin }))
      if (!saved) {
        return show(req, res, { status: 400, values: req.body, error: t('Dieses Projekt gibt es nicht. Kopiere die Adresse aus dem Browser, wenn das Projekt geöffnet ist.') })
      }
      if (req.body.new) await log(req, 'template-added', saved.project.owner_ref, saved.title)
      res.redirect(303, `${BASE}/templates?done=saved`)
    })

    router.post('/templates/remove', async (req, res) => {
      if (!checkForm(req, res)) return
      if (!ObjectId.isValid(String(req.body.project))) return res.status(400).send('Invalid project')
      const removed = await templates.remove(req.body.project)
      if (removed) {
        const project = await overleaf.db.collection('projects').findOne({ _id: removed._id }, { projection: { owner_ref: 1 } })
        await log(req, 'template-removed', project?.owner_ref, removed.title)
      }
      res.redirect(303, `${BASE}/templates?done=removed`)
    })
  }
}
