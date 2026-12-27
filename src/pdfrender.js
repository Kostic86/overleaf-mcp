// Render PDF pages to images with pdf.js and @napi-rs/canvas (no system
// packages needed), so that MCP clients can look at the layout.

import { createRequire } from 'node:module'
import path from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

const require = createRequire(import.meta.url)
const PDFJS_DIR = path.dirname(require.resolve('pdfjs-dist/package.json'))
// pdf.js reads these with fs when given as paths ending in a slash
const STANDARD_FONTS = path.join(PDFJS_DIR, 'standard_fonts') + path.sep
const CMAPS = path.join(PDFJS_DIR, 'cmaps') + path.sep

export const MAX_PAGES_PER_CALL = 5
// Longest side of a rendered page, so images stay usable for MCP clients
const MAX_SIDE_PX = 2000
// Above this a page is sent as JPEG instead of PNG
const MAX_PNG_BYTES = 900 * 1024

export class PageSpecError extends Error {}

/**
 * Parse "3", "2-4" or "1,3,5-6" into a sorted list of page numbers.
 * Throws PageSpecError for bad input or pages outside 1..pageCount.
 */
export function parsePages(spec, pageCount) {
  const value = String(spec ?? '1').replace(/\s+/g, '')
  if (!/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(value)) {
    throw new PageSpecError(`Pages must look like "3", "2-4" or "1,3,5-6", not "${spec}"`)
  }
  const pages = new Set()
  for (const part of value.split(',')) {
    const [from, to = from] = part.split('-').map(Number)
    if (from < 1 || to < from) throw new PageSpecError(`Bad page range "${part}"`)
    if (to > pageCount) {
      throw new PageSpecError(`The PDF has ${pageCount} page(s); page ${to} does not exist`)
    }
    for (let page = from; page <= to; page++) {
      pages.add(page)
      if (pages.size > MAX_PAGES_PER_CALL) {
        throw new PageSpecError(`At most ${MAX_PAGES_PER_CALL} pages per call`)
      }
    }
  }
  return [...pages].sort((a, b) => a - b)
}

/** Open a PDF from a buffer. Call closePdf() on the result when done. */
export async function openPdf(buffer) {
  return getDocument({
    data: new Uint8Array(buffer),
    standardFontDataUrl: STANDARD_FONTS,
    cMapUrl: CMAPS,
    cMapPacked: true,
    isEvalSupported: false,
    verbosity: 0,
  }).promise
}

/** Free what openPdf took (pdf.js 6 does this on the loading task). */
export async function closePdf(pdf) {
  await pdf.loadingTask.destroy()
}

/**
 * Render one page. Returns { data: base64, mimeType, width, height }.
 * dpi is the resolution; 72 dpi is the PDF's own size.
 */
export async function renderPage(pdf, pageNumber, dpi) {
  const page = await pdf.getPage(pageNumber)
  try {
    let scale = dpi / 72
    const base = page.getViewport({ scale: 1 })
    const longest = Math.max(base.width, base.height) * scale
    if (longest > MAX_SIDE_PX) scale *= MAX_SIDE_PX / longest
    const viewport = page.getViewport({ scale })
    const width = Math.ceil(viewport.width)
    const height = Math.ceil(viewport.height)
    const { canvas, context } = pdf.canvasFactory.create(width, height)
    // White background: PDFs are transparent where nothing is drawn
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    await page.render({ canvasContext: context, canvas, viewport }).promise
    let buffer = await canvas.encode('png')
    let mimeType = 'image/png'
    if (buffer.length > MAX_PNG_BYTES) {
      buffer = await canvas.encode('jpeg', 85)
      mimeType = 'image/jpeg'
    }
    pdf.canvasFactory.destroy({ canvas, context })
    return { data: buffer.toString('base64'), mimeType, width, height }
  } finally {
    page.cleanup()
  }
}
