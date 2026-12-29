import { randomUUID } from 'node:crypto'
import { access, chmod, constants, copyFile, cp, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import chromium, { inflate } from '@sparticuz/chromium'

// Chromium resolves SwiftShader next to the executable. Fontconfig and
// AL2023 still expect their original temporary paths. Never cache sessions.
async function preparedExecutable(root, directory) {
  const source = join(root, 'chromium.bin')
  const file = await stat(source)
  if (!file.isFile() || !file.size) throw new Error('Invalid packaged Chromium')
  // Finish each copy before returning or rejecting the shared setup promise.
  for (const name of ['fonts', 'al2023']) {
    await cp(join(root, name), join(directory, name), { recursive: true })
  }
  try {
    await access(source, constants.X_OK)
    return source
  } catch (error) {
    if (error.code !== 'EACCES') throw error
  }
  // Some packagers strip execute bits. Copy the binary and adjacent libraries
  // into a private directory before starting, never retry a shopping action.
  const local = await mkdtemp(join(directory, 'journey-'))
  try {
    await cp(root, local, { recursive: true, filter: path =>
      path !== join(root, 'fonts') && path !== join(root, 'al2023') })
    const executable = join(local, 'chromium.bin')
    await chmod(executable, 0o700)
    return executable
  } catch (error) {
    await rm(local, { recursive: true, force: true })
    throw error
  }
}

export async function journeyExecutable({
  source = join(process.cwd(), '.journey', 'chromium.bin'),
  runtime = join(dirname(source), 'runtime'),
  directory = tmpdir(),
  fallback = () => chromium.executablePath(),
  unpack = inflate
} = {}) {
  const prepared = await stat(runtime).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (prepared) return preparedExecutable(runtime, directory)

  // Previous packages contain only the executable plus three archives.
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
