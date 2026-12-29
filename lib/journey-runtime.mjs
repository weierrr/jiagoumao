import { randomUUID } from 'node:crypto'
import { chmod, copyFile, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import chromium, { inflate } from '@sparticuz/chromium'

// Keep the executable beside SwiftShader in tmpdir. Only the executable path
// is cached by the caller, never a browser, profile or shopping session.
export async function journeyExecutable({
  source = join(process.cwd(), '.journey', 'chromium.bin'),
  directory = tmpdir(),
  fallback = () => chromium.executablePath(),
  unpack = inflate
} = {}) {
  const file = await stat(source).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!file) return fallback()
  if (!file.isFile() || !file.size) throw new Error('Invalid packaged Chromium')
  const bin = fileURLToPath(new URL('../bin/', import.meta.resolve('@sparticuz/chromium')))
  const assets = ['fonts.tar.br', 'swiftshader.tar.br', 'al2023.tar.br']
  const destination = join(directory, 'journey-chromium')
  const temp = destination + '.' + randomUUID()
  try {
    await Promise.all(assets.map(name => unpack(join(bin, name))))
    await copyFile(source, temp)
    await chmod(temp, 0o700)
    await rename(temp, destination)
    return destination
  } finally {
    await rm(temp, { force: true })
  }
}
