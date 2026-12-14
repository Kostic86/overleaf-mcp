// Entry point: MCP over Streamable HTTP (stateless), plus signed downloads.

import { timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import express from 'express'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { loadConfig } from './config.js'
import { Overleaf } from './overleaf.js'
import { registerTools, verifyDownloadLink, getLastCompile } from './tools.js'

const config = loadConfig()
const overleaf = new Overleaf(config)
await overleaf.connect()

const INSTRUCTIONS = `This server gives access to the Overleaf projects of ${config.userEmail}.
Find projects with list_projects and their files with list_files. Read with read_file, change text
with edit_file (small changes) or write_file (whole files). Changes appear live for anyone who has
the project open, like a collaborator typing, so prefer targeted edits over rewriting whole files.
After changing a document, compile to check for errors.`

function createServer() {
  const server = new McpServer(
    { name: 'overleaf', version: '0.1.0' },
    { instructions: INSTRUCTIONS }
  )
  registerTools(server, overleaf, config)
  return server
}

function tokenMatches(given) {
  const expected = Buffer.from(config.token)
  const actual = Buffer.from(String(given || ''))
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function requireToken(req, res, next) {
  const header = req.headers.authorization || ''
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : null
  const fromPath = config.allowTokenInPath ? req.params.token : null
  if (tokenMatches(bearer) || (fromPath && tokenMatches(fromPath))) {
    return next()
  }
  res.status(401).json({
    jsonrpc: '2.0',
    error: { code: -32001, message: 'Unauthorized' },
    id: null,
  })
}

async function handleMcp(req, res) {
  const server = createServer()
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
  const kind = { 'output.pdf': 'pdf', 'project.zip': 'zip' }[file]
  if (
    !kind ||
    !/^[0-9a-f]{24}$/.test(projectId) ||
    !verifyDownloadLink(config, projectId, kind, req.query.expires, req.query.sig)
  ) {
    return res.status(403).send('Link invalid or expired')
  }
  try {
    const project = await overleaf.getProject(projectId)
    const safeName = project.name.replace(/[^\w.-]+/g, '_').slice(0, 80) || 'project'
    if (kind === 'zip') {
      const upstream = await overleaf.fetchProjectZip(projectId)
      return pipe(upstream, res, 'application/zip', `${safeName}.zip`)
    }
    const last = getLastCompile(projectId)
    if (!last?.pdfUrlPath) return res.status(404).send('No PDF; compile first')
    const upstream = await overleaf.fetchOutput(last.pdfUrlPath)
    return pipe(upstream, res, 'application/pdf', `${safeName}.pdf`)
  } catch (err) {
    console.error(err)
    if (!res.headersSent) res.status(500).send('Download failed')
  }
})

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
    `overleaf-mcp listening on ${config.host}:${config.port} for ${config.userEmail}`
  )
})

async function shutdown() {
  httpServer.close()
  await overleaf.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
