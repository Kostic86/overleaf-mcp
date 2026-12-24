// Tells admins when something needs attention (backup failed, a service is
// down, disk full, self-check failed, new Overleaf version) by e-mail, ntfy
// or webhook. Says so once, again as a reminder, and when it is over.

import { createTransport } from 'nodemailer'
import { t, withLanguage } from './i18n.js'

const REMIND_MS = 3 * 24 * 60 * 60 * 1000
const CHECK_EVERY_MS = 5 * 60 * 1000
const STATE_ID = 'notify'

// ---------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------

/** Notification settings from environment variables. */
export function notifySettings(env) {
  const list = value => String(value || '').split(',').map(x => x.trim()).filter(Boolean)
  const url = (name, value) => {
    if (!value) return null
    try {
      const parsed = new URL(value)
      if (/^https?:$/.test(parsed.protocol)) return parsed.href
    } catch {
      // Reported below
    }
    throw new Error(`${name} must be an http(s) address`)
  }
  const email = list(env.NOTIFY_EMAIL)
  // The names Overleaf uses, so the lines can be copied from variables.env
  const smtpHost = env.OVERLEAF_EMAIL_SMTP_HOST
  if (email.length && !smtpHost) throw new Error('NOTIFY_EMAIL needs OVERLEAF_EMAIL_SMTP_HOST (copy the OVERLEAF_EMAIL_… lines from variables.env)')
  const ntfy = url('NOTIFY_NTFY', env.NOTIFY_NTFY)
  if (ntfy && !new URL(ntfy).pathname.replace(/\/+$/, '').slice(1)) throw new Error('NOTIFY_NTFY needs a topic, e.g. https://ntfy.sh/my-secret-topic')
  const isTrue = value => /^(true|1|yes)$/i.test(String(value || ''))
  return {
    email,
    smtp: email.length
      ? {
          host: smtpHost,
          port: Number(env.OVERLEAF_EMAIL_SMTP_PORT) || (isTrue(env.OVERLEAF_EMAIL_SMTP_SECURE) ? 465 : 587),
          secure: isTrue(env.OVERLEAF_EMAIL_SMTP_SECURE),
          ignoreTLS: isTrue(env.OVERLEAF_EMAIL_SMTP_IGNORE_TLS),
          auth: env.OVERLEAF_EMAIL_SMTP_USER ? { user: env.OVERLEAF_EMAIL_SMTP_USER, pass: env.OVERLEAF_EMAIL_SMTP_PASS || '' } : undefined,
          tls: { rejectUnauthorized: env.OVERLEAF_EMAIL_SMTP_TLS_REJECT_UNAUTH !== 'false' },
          connectionTimeout: 15000,
          greetingTimeout: 15000,
          socketTimeout: 30000,
        }
      : null,
    from: env.OVERLEAF_EMAIL_FROM_ADDRESS || email[0] || null,
    ntfy,
    ntfyToken: env.NOTIFY_NTFY_TOKEN || null,
    webhook: url('NOTIFY_WEBHOOK', env.NOTIFY_WEBHOOK),
  }
}

async function post(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  await res.arrayBuffer().catch(() => {})
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

/** The configured channels: [{ name, target, send(message) }]. */
export function channels(settings, { createMailer = createTransport } = {}) {
  const out = []
  if (settings.email.length) {
    out.push({
      name: 'E-Mail', // translated on the page
      target: settings.email.join(', '),
      send: ({ title, text, link }) =>
        createMailer(settings.smtp).sendMail({
          from: settings.from,
          to: settings.email,
          subject: title,
          text: link ? `${text}\n\n${link}\n` : `${text}\n`,
          // No out-of-office answers to these
          headers: { 'Auto-Submitted': 'auto-generated' },
        }),
    })
  }
  if (settings.ntfy) {
    const url = new URL(settings.ntfy)
    const topic = url.pathname.replace(/\/+$/, '').split('/').pop()
    const base = `${url.origin}${url.pathname.replace(/\/+$/, '').slice(0, -topic.length)}`
    out.push({
      name: 'ntfy',
      // The topic is as good as a password
      target: `${url.origin}/${topic.slice(0, 3)}…`,
      send: ({ title, text, link, urgent }) =>
        post(
          base,
          { topic: decodeURIComponent(topic), title, message: text, priority: urgent ? 4 : 3, click: link || undefined },
          settings.ntfyToken ? { Authorization: `Bearer ${settings.ntfyToken}` } : {}
        ),
    })
  }
  if (settings.webhook) {
    out.push({
      name: 'Webhook',
      target: new URL(settings.webhook).origin,
      // "text" for Slack and Mattermost, "content" for Discord (at most 2000)
      send: ({ title, text, link }) => {
        const all = [title, text, link].filter(Boolean).join('\n').slice(0, 1900)
        return post(settings.webhook, { text: all, content: all })
      },
    })
  }
  return out
}

// ---------------------------------------------------------------------
// What to say when
// ---------------------------------------------------------------------

/**
 * Compare the problems of this check with what is known. Pure: returns the
 * new state and what to announce. A problem counts once it shows up in two
 * checks in a row, so a restart does not raise an alarm.
 *
 * problems: [{ id, text }]; state: { open: { id: { text, since, seen, toldAt } } }
 */
export function compareProblems(problems, state, now = new Date()) {
  const known = state?.open || {}
  const open = {}
  const news = []
  const reminders = []
  for (const { id, text } of problems) {
    const before = known[id]
    const entry = { text, since: before?.since || now, seen: (before?.seen || 0) + 1, toldAt: before?.toldAt || null }
    open[id] = entry
    if (entry.seen < 2) continue
    if (!entry.toldAt) news.push(id)
    else if (now - new Date(entry.toldAt) >= REMIND_MS) reminders.push(id)
  }
  const solved = Object.entries(known)
    .filter(([id, entry]) => !open[id] && entry.toldAt)
    .map(([id]) => id)
  return { open, news, reminders, solved }
}

export class Notifier {
  /**
   * findProblems() returns [{ id, text }], findUpdate() the newer Overleaf
   * version or null. collection keeps the state across restarts.
   */
  constructor({ channels: list, collection, findProblems, findUpdate = async () => null, language = 'en', link = null }) {
    this.channels = list
    this.collection = collection
    this.findProblems = findProblems
    this.findUpdate = findUpdate
    this.language = language
    this.link = link
    this.state = null
  }

  get enabled() {
    return this.channels.length > 0
  }

  /** Send to all channels. Throws only if none took it. Returns the errors. */
  async send(message) {
    const errors = []
    await Promise.all(
      this.channels.map(async channel => {
        try {
          await channel.send({ link: this.link, ...message })
        } catch (err) {
          errors.push(`${channel.name}: ${err.message}`)
        }
      })
    )
    for (const e of errors) console.error(`Notification not sent. ${e}`)
    this.state = { ...this.state, lastError: errors.length ? errors.join('; ') : null, lastErrorAt: errors.length ? new Date() : null }
    if (errors.length < this.channels.length) this.state.lastSentAt = new Date()
    else throw new Error(errors.join('; '))
    return errors
  }

  /** Try all channels now; returns the errors. */
  async test() {
    await this._load()
    const message = withLanguage(this.language, () => ({
      title: t('Testnachricht von Overleaf'),
      text: t('Die Benachrichtigungen funktionieren. So meldet sich der Server, wenn etwas zu prüfen ist.'),
    }))
    try {
      return await this.send(message)
    } catch (err) {
      return [err.message]
    } finally {
      await this._save()
    }
  }

  async check(now = new Date()) {
    await this._load()
    const problems = await withLanguage(this.language, () => this.findProblems())
    const { open, news, reminders, solved } = compareProblems(problems, this.state, now)
    const before = this.state.open || {}
    const texts = ids => ids.map(id => `• ${open[id].text}`).join('\n')
    this.state = { ...this.state, open, checkedAt: now }

    const say = async (build, done, failed) => {
      try {
        await this.send(withLanguage(this.language, build))
        done?.()
      } catch {
        // Logged; tried again at the next check
        failed?.()
      }
    }
    if (news.length || reminders.length) {
      await say(
        () => ({
          title: news.length ? t('Overleaf: Bitte prüfen') : t('Overleaf: Immer noch zu prüfen'),
          text: [news.length && texts(news), reminders.length && `${news.length ? `${t('Weiterhin:')}\n` : ''}${texts(reminders)}`].filter(Boolean).join('\n\n'),
          urgent: true,
        }),
        () => {
          for (const id of [...news, ...reminders]) open[id].toldAt = now
        }
      )
    }
    if (solved.length) {
      await say(
        () => ({
          title: t('Overleaf: Wieder in Ordnung'),
          text: `${t('Nicht mehr der Fall:')}\n${solved.map(id => `• ${before[id].text}`).join('\n')}`,
        }),
        null,
        () => {
          for (const id of solved) open[id] = before[id]
        }
      )
    }
    const update = await this.findUpdate().catch(() => null)
    if (update && update !== this.state.toldVersion) {
      await say(
        () => ({
          title: t('Overleaf {version} ist verfügbar', { version: update }),
          text: t('Es gibt eine neue Version von Overleaf. Release-Notes und Hinweise stehen auf der Statusseite.'),
        }),
        () => {
          this.state.toldVersion = update
        }
      )
    }
    await this._save()
  }

  start({ delayMs = 2 * 60 * 1000, everyMs = CHECK_EVERY_MS } = {}) {
    const run = () => {
      // A slow check must not overlap with the next one
      this.running ||= this.check()
        .catch(err => console.error('Could not check for notifications:', err.message))
        .finally(() => {
          this.running = null
        })
    }
    this.timers = [setTimeout(run, delayMs), setInterval(run, everyMs)]
    for (const timer of this.timers) timer.unref?.()
  }

  stop() {
    this.timers?.forEach(clearInterval)
  }

  /** For the status page. */
  async info() {
    await this._load()
    const { lastSentAt = null, lastError = null, lastErrorAt = null } = this.state
    return { channels: this.channels.map(({ name, target }) => ({ name, target })), lastSentAt, lastError, lastErrorAt }
  }

  // The state lives in memory, so that a broken database can be reported
  async _load() {
    if (this.state) return
    try {
      const { _id, ...stored } = (await this.collection.findOne({ _id: STATE_ID })) || {}
      this.state = stored
    } catch {
      this.state = {}
    }
  }

  async _save() {
    try {
      await this.collection.replaceOne({ _id: STATE_ID }, this.state, { upsert: true })
    } catch (err) {
      console.error('Could not store the state of the notifications:', err.message)
    }
  }
}
