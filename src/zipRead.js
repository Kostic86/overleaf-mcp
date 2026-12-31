// Just enough of the ZIP format to read the parts of a .docx file.

import { inflateRawSync } from 'node:zlib'

export class ZipError extends Error {}

const EOCD = 0x06054b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50

/**
 * The entries of a ZIP archive as [{ name, size, read() }]. read() returns
 * the uncompressed bytes and refuses entries larger than maxEntryBytes,
 * so a small archive cannot unpack into gigabytes.
 */
export function readZip(buffer, { maxEntryBytes = 100 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new ZipError('Not a ZIP file')
  let eocd = -1
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === EOCD) {
      eocd = i
      break
    }
  }
  if (eocd === -1) throw new ZipError('Not a ZIP file')
  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries = []
  for (let n = 0; n < count; n++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL) {
      throw new ZipError('Damaged ZIP file')
    }
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const size = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength
    entries.push({
      name,
      size,
      read() {
        if (size > maxEntryBytes) throw new ZipError(`${name} is too large`)
        if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL) {
          throw new ZipError('Damaged ZIP file')
        }
        const start = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28)
        const data = buffer.subarray(start, start + compressedSize)
        if (method === 0) return Buffer.from(data)
        if (method === 8) {
          try {
            return inflateRawSync(data, { maxOutputLength: maxEntryBytes })
          } catch {
            throw new ZipError(`${name} cannot be unpacked`)
          }
        }
        throw new ZipError(`${name} uses an unsupported compression`)
      },
    })
  }
  return entries
}
