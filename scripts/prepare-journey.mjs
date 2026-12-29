// Optional server-only artifact. Never write browser binaries to public/ or dist/.
import { inflate } from '@sparticuz/chromium'
import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, open, rename, rm, stat } from 'node:fs/promises'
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

// Only the build CLI redirects the library's extraction directory. Keep the
// runtime and original .br files outside Vite's public asset tree.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bin = fileURLToPath(new URL('../bin/', import.meta.resolve('@sparticuz/chromium')))
  const root = join(process.cwd(), '.journey')
  await mkdir(root, { recursive: true })
  const staging = await mkdtemp(join(root, 'build-'))
  process.env.TMPDIR = staging
  try {
    await prepareJourney(join(bin, 'chromium.br'), join(staging, 'chromium.bin'))
    for (const name of ['fonts', 'swiftshader', 'al2023']) await inflate(join(bin, name + '.tar.br'))
    for (const name of ['fonts/fonts.conf', 'fonts/fonts/Open_Sans/OpenSans-Regular.ttf',
      'al2023/lib/libnss3.so', 'libGLESv2.so', 'libEGL.so', 'libvk_swiftshader.so',
      'libvulkan.so.1', 'vk_swiftshader_icd.json']) {
      const file = await stat(join(staging, name))
      if (!file.isFile() || !file.size) throw new Error('Invalid Chromium asset: ' + name)
    }
    const destination = join(root, 'runtime')
    await rm(destination, { recursive: true, force: true })
    await rename(staging, destination)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
