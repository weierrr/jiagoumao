import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { journeyExecutable } from '../lib/journey-runtime.mjs'
import { prepareJourney } from '../scripts/prepare-journey.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'journey-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, source: join(directory, '.journey', 'chromium.bin'), archive: join(directory, 'chromium.br') }
}

test('prepared Linux binary keeps its bytes, private execute mode and three support archives', async t => {
  const paths = await fixture(t)
  const elf = Buffer.alloc(64)
  elf.write('\x7fELF\x02')
  elf.writeUInt16LE(62, 18)
  await writeFile(paths.archive, brotliCompressSync(elf))
  await prepareJourney(paths.archive, paths.source)
  const assets = []
  const exe = await journeyExecutable({ ...paths, unpack: path => assets.push(basename(path)), fallback: assert.fail })
  assert.deepEqual(assets.sort(), ['al2023.tar.br', 'fonts.tar.br', 'swiftshader.tar.br'])
  assert.deepEqual(await readFile(exe), elf)
  assert.equal((await stat(exe)).mode & 0o777, 0o700)
})

test('only a missing optional artifact uses the original loader', async t => {
  const paths = await fixture(t)
  assert.equal(await journeyExecutable({ ...paths, fallback: () => 'original' }), 'original')
  await assert.rejects(journeyExecutable({ ...paths, source: paths.directory, fallback: assert.fail }), /Invalid packaged/)
})

test('failed build never publishes a partial or incompatible browser', async t => {
  const { archive, source, directory } = await fixture(t)
  for (const data of [Buffer.from('truncated'), brotliCompressSync(Buffer.alloc(64))]) {
    await writeFile(archive, data)
    await assert.rejects(prepareJourney(archive, source))
    assert.deepEqual(await readdir(join(directory, '.journey')), [])
  }
})

test('missing runtime libraries stop launch and leave no executable', async t => {
  const { archive, directory } = await fixture(t)
  await writeFile(archive, 'fixture')
  await assert.rejects(journeyExecutable({ directory, source: archive, fallback: assert.fail,
    unpack: async () => { throw new Error('asset failed') } }), /asset failed/)
  assert.deepEqual(await readdir(directory), ['chromium.br'])
})

if (process.platform === 'linux' && process.arch === 'x64') {
  test('Linux smoke: launch the packaged binary without falling back to Brotli', async t => {
    const { existsSync } = await import('node:fs')
    const source = join(process.cwd(), '.journey', 'chromium.bin')
    if (!existsSync(source)) return t.skip('Run node scripts/prepare-journey.mjs first')
    const { default: chromium } = await import('@sparticuz/chromium')
    const { default: puppeteer } = await import('puppeteer-core')
    const executablePath = await journeyExecutable({ source, fallback: assert.fail })
    const browser = await puppeteer.launch({ executablePath, args: chromium.args, headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage()
    await page.setContent('<button onclick="document.querySelector(\'dialog\').showModal()">Add</button><dialog>Cart</dialog>')
    await page.click('button')
    assert.equal(await page.$eval('dialog[open]', el => el.innerText), 'Cart')
  })
}
