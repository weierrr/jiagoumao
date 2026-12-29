// Optional server-only artifact. Never write browser binaries to public/ or dist/.
import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { createBrotliDecompress } from 'node:zlib'

export async function prepareJourney(source, destination) {
  await mkdir(dirname(destination), { recursive: true })
  const temp = destination + '.' + randomUUID()
  try {
    await pipeline(createReadStream(source), createBrotliDecompress({ chunkSize: 1024 * 1024 }),
      createWriteStream(temp, { flags: 'wx', mode: 0o700 }))
    const file = await open(temp, 'r')
    try {
      const header = Buffer.alloc(20)
      await file.read(header)
      if (header.readUInt32BE() !== 0x7f454c46 || header[4] !== 2 || header.readUInt16LE(18) !== 62) {
        throw new Error('Expected Linux x64 Chromium')
      }
    } finally {
      await file.close()
    }
    await rename(temp, destination)
  } finally {
    await rm(temp, { force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const binary = fileURLToPath(new URL('../bin/chromium.br', import.meta.resolve('@sparticuz/chromium')))
  await prepareJourney(binary, join(process.cwd(), '.journey', 'chromium.bin'))
}
