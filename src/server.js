// Entry point: MCP over Streamable HTTP (stateless), plus signed downloads.

import { timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import express from 'express'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { loadConfig } from './config.js'
import { Overleaf } from './overleaf.js'
import { registerTools, verifyDownloadLink, verifyUploadLink, fetchLastPdf, MAX_UPLOAD_BYTES } from './tools.js'
import { OverleafError } from './overleaf.js'
import { CompileStore } from './compileStore.js'
import { registerMoreTools } from './moreTools.js'
import { registerReferenceTools } from './referenceTools.js'
import { registerLintTools } from './lintTools.js'
import { registerSubmissionTools } from './submissionTools.js'
import { registerCommentTools } from './commentTools.js'
import { registerChangeTools } from './changeTools.js'
import { registerReviewTools } from './reviewTools.js'
import { getVenue } from './venues.js'
import { registerDocxTools, docxKind, docxOptions } from './docxTools.js'
import { Pandoc, projectToDocx } from './pandoc.js'
import { WordFileStore, MAX_WORD_FILE_BYTES, KEEP_WORD_FILE_DAYS } from './wordFiles.js'
import { ZoteroStore } from './zotero.js'
import { registerZoteroTools } from './zoteroTools.js'
import { registerDiffPdfTools, diffStoreKey } from './diffPdfTools.js'
import { RateLimiter } from './rateLimit.js'
import { KeyStore } from './keys.js'
import { keysRouter } from './keysPage.js'
import { toolsRouter } from './toolsPage.js'
import { adminRouter } from './adminPage.js'
import { problemsToReport, statusRoutes } from './statusPage.js'
import { Notifier, channels } from './notify.js'
import { TemplateStore } from './templates.js'
import { templateRoutes } from './templatesPage.js'
import { adminLogRoutes } from './adminLogPage.js'
import { AdminLog } from './adminLog.js'
import { StatusService } from './status.js'
import { UsageLog, instrumentServer } from './usage.js'
import { VERSION } from './source.js'
import { languageMiddleware } from './i18n.js'

const config = loadConfig()
const overleaf = new Overleaf(config)
await overleaf.connect()
const keyStore = new KeyStore(overleaf.db)
await keyStore.init()
const usageLog = new UsageLog(overleaf.db, { days: config.usageLogDays })
await usageLog.init()
const zotero = config.zotero ? new ZoteroStore(overleaf.db, config.token) : null
const limiter = new RateLimiter({
  callsPerMinute: config.callsPerMinute,
  compilesPerMinute: config.compilesPerMinute,
})
const templates = new TemplateStore(overleaf.db)
const compiles = new CompileStore(overleaf.db)
const pandoc = new Pandoc(config.pandocUrl, { timeoutMs: config.pandocTimeoutSeconds * 1000 })
await compiles.init()
const wordFiles = new WordFileStore(overleaf.db)
await wordFiles.init()

// The account MCP_TOKEN acts as
const tokenUserId = await overleaf.findUserIdByEmail(config.userEmail)
if (!tokenUserId) {
  throw new Error(`No Overleaf user with email ${config.userEmail} was found`)
}

function instructions(email, key) {
  let text = `This server gives access to the Overleaf projects of ${email}.
Find projects with list_projects and their files with list_files. Read with read_file, change text
with edit_file (small changes) or write_file (whole files). Changes appear live for anyone who has
the project open, like a collaborator typing, so prefer targeted edits over rewriting whole files.
After changing a document, compile to check for errors.`
  if (key?.readOnly) {
    text += `\nThis connection uses a read-only key: it can read, search and compile, but not change
anything. If a change is needed, suggest it to the user instead.`
  }
  if (key?.projectIds) {
    text += `\nThis connection is limited to ${key.projectIds.length} project(s); list_projects shows them.`
  }
  return text
}

function createServer(user, key) {
  const server = new McpServer(
    { name: 'overleaf', version: VERSION },
    { instructions: instructions(user.email, key) }
  )
  const scoped = overleaf.forUser(user._id, key)
  instrumentServer(server, {
    access: { user, key },
    usageLog,
    resolveProject: ref => scoped.getProject(ref),
    limiter,
  })
  registerTools(server, scoped, config, compiles, templates)
  registerMoreTools(server, scoped)
  registerReferenceTools(server, scoped)
  registerLintTools(server, scoped)
  registerSubmissionTools(server, scoped)
  registerCommentTools(server, scoped)
  registerChangeTools(server, scoped)
  registerReviewTools(server, scoped, { getVenue })
  registerDiffPdfTools(server, scoped, config, compiles)
  registerDocxTools(server, scoped, { config, pandoc, wordFiles })
  if (zotero) registerZoteroTools(server, scoped, { store: zotero, config, userId: user._id })
  return server
}

function tokenMatches(given) {
  const expected = Buffer.from(config.token)
  const actual = Buffer.from(String(given || ''))
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

// When MCP_TOKEN was last used, since this process started
let tokenLastUsedAt = null

/** What /mcp/keys shows about MCP_TOKEN, only for the account it acts as. */
function serverTokenInfo(userId) {
  if (!tokenUserId.equals(userId)) return null
  return { hint: config.token.slice(0, 6), lastUsedAt: tokenLastUsedAt }
}

/**
 * Who a token or personal key acts as: { userId, key }, where key is null
 * for the server token and holds the key's limits otherwise. Null when the
 * credential is unknown or expired.
 */
async function accessForCredential(credential) {
  if (!credential) return null
  if (tokenMatches(credential)) {
    tokenLastUsedAt = new Date()
    return { userId: tokenUserId, key: null }
  }
  if (config.userKeys) {
    const key = await keyStore.verify(credential)
    if (key) return { userId: key.userId, key }
  }
  return null
}

async function requireToken(req, res, next) {
  const header = req.headers.authorization || ''
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : null
  const fromPath = config.allowTokenInPath ? req.params.token : null
  const access = (await accessForCredential(bearer)) || (await accessForCredential(fromPath))
  const userId = access?.userId
  // The user may have been deleted since the key was made
  const user = userId && (await overleaf.getUser(userId))
  if (user) {
    req.overleafUser = user
    req.mcpKey = access.key
    return next()
  }
  res.status(401).json({
    jsonrpc: '2.0',
    error: { code: -32001, message: 'Unauthorized' },
    id: null,
  })
}

async function handleMcp(req, res) {
  const server = createServer(req.overleafUser, req.mcpKey)
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true,
  })
  res.on('close', () => {
    transport.close()
    server.close()
  })
  try {
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  } catch (err) {
    console.error(err)
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null,
      })
    }
  }
}

function methodNotAllowed(req, res) {
  res.status(405).set('Allow', 'POST').json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed' },
    id: null,
  })
}

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '75mb' }))

function health(req, res) {
  res.json({ ok: true })
}
app.get('/health', health)
app.get('/mcp/health', health)

async function pipe(upstream, res, contentType, filename) {
  res.set('Content-Type', contentType)
  res.set('Content-Disposition', `attachment; filename="${filename}"`)
  res.set('Cache-Control', 'no-store')
  Readable.fromWeb(upstream.body).pipe(res)
}

app.get('/mcp/download/:projectId/:file', async (req, res) => {
  const { projectId, file } = req.params
  const kind = { 'output.pdf': 'pdf', 'project.zip': 'zip', 'changes.pdf': 'diff', 'project.docx': docxKind(req.query) }[file]
  if (
    !kind ||
    !/^[0-9a-f]{24}$/.test(projectId) ||
    !verifyDownloadLink(config, projectId, kind, req.query)
  ) {
    return res.status(403).send('Link invalid or expired')
  }
  try {
    // Runs with the access of the user the link was made for
    const userView = overleaf.forUser(req.query.user)
    const project = await userView.getProject(projectId)
    const safeName = project.name.replace(/[^\w.-]+/g, '_').slice(0, 80) || 'project'
    if (kind === 'zip') {
      const upstream = await overleaf.fetchProjectZip(projectId)
      return pipe(upstream, res, 'application/zip', `${safeName}.zip`)
    }
    if (kind === 'diff') {
      // Made by create_diff_pdf; it is not made again here, as the link
      // does not know which versions were compared
      const last = await compiles.get(diffStoreKey(projectId))
      if (!last?.pdfUrlPath) return res.status(404).send('No PDF with changes; create it first')
      let upstream
      try {
        upstream = await userView.fetchOutput(last.pdfUrlPath)
      } catch {
        return res.status(410).send('The PDF with changes is no longer there; create it again')
      }
      return pipe(upstream, res, 'application/pdf', `${safeName}-changes.pdf`)
    }
    if (file === 'project.docx') {
      const { buffer } = await projectToDocx(pandoc, userView, project, docxOptions(req.query))
      res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      res.set('Content-Disposition', `attachment; filename="${safeName}.docx"`)
      res.set('Cache-Control', 'no-store')
      return res.send(buffer)
    }
    if (!(await compiles.get(projectId))?.pdfUrlPath) return res.status(404).send('No PDF; compile first')
    // Compiles again if the compile service no longer has the PDF
    const { response } = await fetchLastPdf(userView, compiles, project)
    return pipe(response, res, 'application/pdf', `${safeName}.pdf`)
  } catch (err) {
    if (err instanceof OverleafError && !res.headersSent) return res.status(422).send(`${err.message}\n`)
    console.error(err)
    if (!res.headersSent) res.status(500).send('Download failed')
  }
})

// Raw body, any content type: curl --upload-file sends none or a guessed one
app.put(
  '/mcp/upload/:projectId',
  express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }),
  async (req, res) => {
    const { projectId } = req.params
    if (!/^[0-9a-f]{24}$/.test(projectId) || !verifyUploadLink(config, projectId, req.query)) {
      return res.status(403).send('Link invalid or expired\n')
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).send('Empty body; send the file with curl --upload-file\n')
    }
    try {
      // The user's rights now, not when the link was made
      const userView = overleaf.forUser(req.query.user)
      await userView.getProject(projectId, { write: true })
      if (/\.docx?$/i.test(req.query.path)) {
        // Overleaf refuses Word files on this interface; keep them for read_docx and import_docx
        if (req.body.length > MAX_WORD_FILE_BYTES) return res.status(413).send('Word files can be at most 15 MB\n')
        await wordFiles.set(projectId, req.query.path, req.body, req.query.user)
        return res.send(
          `Stored ${req.query.path} (${req.body.length} bytes) for read_docx and import_docx for ${KEEP_WORD_FILE_DAYS} days. ` +
            'Overleaf does not keep Word files sent this way in the project.\n'
        )
      }
      await userView.putContents(projectId, req.query.path, req.body)
      res.send(`Uploaded ${req.query.path} (${req.body.length} bytes)\n`)
    } catch (err) {
      if (err instanceof OverleafError) return res.status(400).send(`${err.message}\n`)
      console.error(err)
      res.status(500).send('Upload failed\n')
    }
  }
)

// Before /mcp/:token, which would otherwise catch /mcp/keys and /mcp/admin
if (config.userKeys) {
  app.use('/mcp/keys', languageMiddleware(config.uiLanguage), keysRouter({ config, overleaf, keyStore, usageLog, serverTokenInfo, zotero }))
}
if (config.webTools) {
  app.use('/mcp/tools', languageMiddleware(config.uiLanguage), toolsRouter({ config, overleaf, zotero, templates, limiter }))
}
const status = new StatusService(config, overleaf)
const notifier = new Notifier({
  channels: channels(config.notify),
  collection: overleaf.db.collection('mcpStatus'),
  findProblems: () => problemsToReport(status),
  findUpdate: () => status.newerVersion(),
  language: config.notifyLanguage,
  link: config.publicUrl && config.adminPage ? `${config.publicUrl}/mcp/admin/status` : null,
})
if (notifier.enabled) notifier.start()
if (config.adminPage) {
  const adminLog = new AdminLog(overleaf.db, { days: config.adminLogDays })
  await adminLog.init()
  const extraRoutes = [
    statusRoutes({ config, status, notifier }),
    templateRoutes({ config, overleaf, templates, adminLog }),
    adminLogRoutes({ config, adminLog }),
  ]
  app.use('/mcp/admin', languageMiddleware(config.uiLanguage), adminRouter({ config, overleaf, keyStore, usageLog, adminLog, extraRoutes }))
  if (config.selfCheck) status.startBackground()
  if (config.updateCheck) status.startUpdateCheck()
}

app.post('/mcp', requireToken, handleMcp)
app.get('/mcp', requireToken, methodNotAllowed)
app.delete('/mcp', requireToken, methodNotAllowed)
if (config.allowTokenInPath) {
  app.post('/mcp/:token', requireToken, handleMcp)
  app.get('/mcp/:token', requireToken, methodNotAllowed)
  app.delete('/mcp/:token', requireToken, methodNotAllowed)
}

const httpServer = app.listen(config.port, config.host, () => {
  console.log(
    `overleaf-mcp listening on ${config.host}:${config.port} for ${config.userEmail}` +
      (config.userKeys ? ' and personal keys from /mcp/keys' : '')
  )
})

async function shutdown() {
  httpServer.close()
  status.stop()
  notifier.stop()
  await overleaf.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
