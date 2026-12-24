import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { Notifier, channels, compareProblems, notifySettings } from '../src/notify.js'
import { problemsToReport, statusProblems } from '../src/statusPage.js'

const minutes = n => new Date(Date.UTC(2026, 0, 1, 0, n))
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

test('notifySettings checks what it is given', () => {
  assert.deepEqual(channels(notifySettings({})), [])
  assert.throws(() => notifySettings({ NOTIFY_EMAIL: 'a@x.org' }), /SMTP_HOST/)
  assert.throws(() => notifySettings({ NOTIFY_NTFY: 'https://ntfy.sh/' }), /topic/)
  assert.throws(() => notifySettings({ NOTIFY_WEBHOOK: 'file:///etc/passwd' }), /http/)
  const s = notifySettings({ NOTIFY_EMAIL: 'a@x.org, b@x.org', OVERLEAF_EMAIL_SMTP_HOST: 'h', OVERLEAF_EMAIL_SMTP_SECURE: 'true' })
  assert.deepEqual(s.email, ['a@x.org', 'b@x.org'])
  assert.equal(s.smtp.port, 465)
  assert.equal(s.from, 'a@x.org')
  const shown = channels(notifySettings({ NOTIFY_NTFY: 'https://ntfy.sh/verysecret', NOTIFY_WEBHOOK: 'https://hooks.example/T0/secret' }))
  assert.deepEqual(shown.map(c => c.target), ['https://ntfy.sh/ver…', 'https://hooks.example'])
})

test('compareProblems: second time counts, reminds, notes the end', () => {
  const p = [{ id: 'a', text: 'A' }]
  let r = compareProblems(p, {}, minutes(0))
  assert.deepEqual([r.news, r.solved], [[], []])
  // Gone again before it was reported: nobody needs to know
  assert.deepEqual(compareProblems([], r, minutes(5)).solved, [])
  r = compareProblems(p, r, minutes(5))
  assert.deepEqual(r.news, ['a'])
  r.open.a.toldAt = minutes(5)
  r = compareProblems(p, r, minutes(10))
  assert.deepEqual([r.news, r.reminders], [[], []])
  r = compareProblems(p, r, minutes(5 + 3 * 24 * 60))
  assert.deepEqual(r.reminders, ['a'])
  assert.deepEqual(compareProblems([], r, minutes(9999)).solved, ['a'])
})

function memory() {
  let doc = null
  return { findOne: async () => doc, replaceOne: async (_, value) => { doc = structuredClone(value) } }
}

test('Notifier: one message per problem, retry after a failure, end, new version once', async t => {
  t.mock.method(console, 'error', () => {})
  const sent = []
  let broken = false
  let problems = [{ id: 'disk', text: 'Disk full' }]
  const collection = memory()
  const make = () =>
    new Notifier({
      channels: [{ name: 'x', target: 'x', send: async m => { if (broken) throw new Error('no route'); sent.push(m) } }],
      collection, findProblems: async () => problems, findUpdate: async () => '6.4.1', language: 'en', link: 'https://o/status',
    })
  let n = make()
  await n.check(minutes(0))
  assert.deepEqual(sent.map(m => m.title), ['Overleaf 6.4.1 is available'])
  broken = true
  await n.check(minutes(5))
  assert.match((await n.info()).lastError, /no route/)
  broken = false
  // A restart keeps the state
  n = make()
  await n.check(minutes(10))
  await n.check(minutes(15))
  assert.equal(sent.length, 2)
  assert.equal(sent[1].title, 'Overleaf: please check')
  assert.ok(sent[1].text.includes('• Disk full') && sent[1].urgent && sent[1].link)
  problems = []
  broken = true
  await n.check(minutes(20))
  broken = false
  await n.check(minutes(25))
  await n.check(minutes(30))
  assert.equal(sent.length, 3)
  assert.equal(sent[2].title, 'Overleaf: back to normal')
  assert.equal((await n.info()).lastError, null)
})

test('a broken database does not keep the Notifier quiet', async t => {
  t.mock.method(console, 'error', () => {})
  const sent = []
  const down = async () => { throw new Error('down') }
  const n = new Notifier({
    channels: [{ name: 'x', target: 'x', send: async m => sent.push(m) }],
    collection: { findOne: down, replaceOne: down }, findProblems: async () => [{ id: 'mongo', text: 'MongoDB: down' }], findUpdate: down,
  })
  await n.check(minutes(0))
  await n.check(minutes(5))
  assert.equal(sent.length, 1)
})

test('ntfy and webhook get their formats', async () => {
  const got = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => (body += c)).on('end', () => { got.push([req.url, req.headers.authorization, JSON.parse(body)]); res.end() })
  })
  const port = await listen(server)
  try {
    const list = channels(notifySettings({ NOTIFY_NTFY: `http://127.0.0.1:${port}/push/topic1`, NOTIFY_NTFY_TOKEN: 'tk', NOTIFY_WEBHOOK: `http://127.0.0.1:${port}/hook` }))
    for (const c of list) await c.send({ title: 'Größe', text: 'x', link: 'https://o', urgent: true })
    assert.deepEqual(got[0], ['/push/', 'Bearer tk', { topic: 'topic1', title: 'Größe', message: 'x', priority: 4, click: 'https://o' }])
    assert.deepEqual(got[1], ['/hook', undefined, { text: 'Größe\nx\nhttps://o', content: 'Größe\nx\nhttps://o' }])
  } finally {
    server.close()
  }
})

test('e-mail goes out over SMTP', async () => {
  let mail = ''
  const server = net.createServer(socket => {
    let data = false
    socket.write('220 test\r\n')
    socket.on('data', chunk => {
      const text = chunk.toString()
      if (data) {
        mail += text
        if (mail.includes('\r\n.\r\n')) { data = false; socket.write('250 ok\r\n') }
      } else if (/^DATA/i.test(text)) { data = true; socket.write('354 go\r\n') }
      else if (/^QUIT/i.test(text)) socket.end('221 bye\r\n')
      else { mail += text; socket.write('250 ok\r\n') }
    })
  })
  const port = await listen(server)
  try {
    const [email] = channels(notifySettings({ NOTIFY_EMAIL: 'a@x.org,b@x.org', OVERLEAF_EMAIL_FROM_ADDRESS: 'o@x.org', OVERLEAF_EMAIL_SMTP_HOST: '127.0.0.1', OVERLEAF_EMAIL_SMTP_PORT: String(port) }))
    await email.send({ title: 'Please check', text: 'Disk full', link: 'https://o/status' })
    assert.match(mail, /RCPT TO:<b@x\.org>/)
    assert.match(mail, /Subject: Please check/)
    assert.match(mail, /Disk full\r\n\r\nhttps:\/\/o\/status/)
    assert.match(mail, /Auto-Submitted: auto-generated/)
  } finally {
    server.close()
  }
})

test('problems have stable ids; missing backups are not reported', async () => {
  const s = {
    services: [{ key: 'web', name: 'Web', ok: false }, { key: 'chat', name: 'Chat', ok: true }],
    mongo: { error: 'x' }, redis: {}, tex: {}, disks: [{ label: 'Backup-Ordner', path: '/backups', totalBytes: 100, freeBytes: 5 }],
    backups: { missing: true }, selfcheck: { ok: false, checks: [{ name: 'Dienst Web', ok: false }, { name: 'Redis', ok: true }] },
  }
  assert.deepEqual(statusProblems(s).map(p => p.id), ['service:web', 'mongo', 'selfcheck', 'disk:/backups', 'no-backups'])
  const reported = await problemsToReport({ vitals: async () => s })
  assert.deepEqual(reported.map(p => p.id), ['service:web', 'mongo', 'selfcheck', 'disk:/backups'])
  assert.equal(reported[2].text, 'Der Selbsttest ist fehlgeschlagen: Dienst Web')
  const old = statusProblems({ ...s, services: [], mongo: {}, selfcheck: null, disks: [], backups: { lastRun: { status: 'failed', error: 'e' }, backups: [{ startedAt: '2020-01-01' }] } })
  assert.deepEqual(old.map(p => p.id), ['backup-failed', 'backup-old'])
})
