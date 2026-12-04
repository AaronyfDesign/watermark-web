// @vitest-environment node
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// @ts-expect-error Standalone browser oracle deliberately has no TS declaration.
import { captureDownload, compareIAmBackingReadbacks } from '../browser/fixtures.mjs'

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const matrix = [100, 75, 50, 25].flatMap((scale) => (['png', 'jpeg'] as const).map((format) => ({ scale, format })))
let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'watermark-readback-test-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function identity(bytes: Buffer, id = 'current', scale = 75, format = 'jpeg') {
  const filename = `same-source-i-am-slogan-${scale}pct.${format === 'jpeg' ? 'jpg' : 'png'}`
  const canvas = `${scale}x${scale}`
  const expected = { id, filename, canvas, format: `image/${format}` }
  const emitted = { id, filename, format: expected.format, size: bytes.length, hash: hash(bytes), url: `blob:${id}` }
  const receipt = { exportFilename: filename, exportCanvas: canvas, exportPhoto: canvas,
    exportFormat: expected.format, exportBytes: String(bytes.length) }
  return { expected, emitted, receipt }
}

async function picture(scale: number, format: 'png' | 'jpeg', positive = false) {
  const data = Buffer.alloc(scale * scale * 4).fill(Buffer.from([160, 120, 80, 255]))
  if (positive) for (let i = 0; i < 16; i++) data.set([80, 60, 40, 255], i * 4)
  const image = sharp(data, { raw: { width: scale, height: scale, channels: 4 } })
  return format === 'png' ? image.png().toBuffer() : image.jpeg({ quality: 92 }).toBuffer()
}

async function item(bytes: Buffer, id: string, scale: number, format: 'png' | 'jpeg') {
  const contract = identity(bytes, id, scale, format)
  // Real browser downloads reuse this name. Each action needs its own immutable copy.
  const input = join(root, contract.expected.filename), output = join(root, `${id}-${contract.expected.filename}`)
  await writeFile(input, bytes)
  const captured = await captureDownload(input, output, contract.receipt, contract.emitted, contract.expected)
  return { options: { scale, format }, exportPath: output, readback: captured.identity,
    verified: { hash: hash(captured.bytes), size: captured.bytes.length, canvas: { width: scale, height: scale } } }
}

describe('current Blob → receipt → single read → immutable artifact', () => {
  it('rejects a same-name, same-size stale download instead of accepting size-only completion', async () => {
    const bytes = Buffer.from('current bytes'), stale = Buffer.from('earlier bytes')
    expect(bytes.length).toBe(stale.length)
    const input = join(root, 'same.jpg'), output = join(root, 'saved.jpg')
    await writeFile(input, stale)
    const { expected, emitted, receipt } = identity(bytes)
    await expect(captureDownload(input, output, receipt, emitted, expected)).rejects.toThrow(/do not belong/u)
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(input, bytes)
    const captured = await captureDownload(input, output, receipt, emitted, expected)
    expect(captured.identity.hash).toBe(hash(bytes))
    await writeFile(input, stale) // A subsequent browser download cannot rewrite this capture.
    expect(captured.bytes).toEqual(bytes)
    expect(await readFile(output)).toEqual(bytes)
  })

  it.each(['id', 'filename', 'format', 'size', 'hash', 'error'] as const)('rejects an incorrect emitted %s', async (key) => {
    const bytes = Buffer.from('actual download'), { expected, emitted, receipt } = identity(bytes)
    const changed = { ...emitted, [key]: key === 'size' ? bytes.length + 1 : 'stale' }
    await expect(captureDownload(bytes, join(root, 'saved'), receipt, changed, expected)).rejects.toThrow()
  })

  it.each(['exportFilename', 'exportFormat', 'exportCanvas', 'exportPhoto', 'exportBytes'] as const)(
    'rejects a reused receipt with wrong %s even if the bytes match', async (key) => {
      const bytes = Buffer.from('actual download'), { expected, emitted, receipt } = identity(bytes)
      await expect(captureDownload(bytes, join(root, 'saved'), { ...receipt, [key]: 'stale' }, emitted, expected)).rejects.toThrow()
    },
  )

  it('rejects a partial file, without retries or writing a misleading evidence file', async () => {
    const bytes = Buffer.from('complete download'), { expected, emitted, receipt } = identity(bytes)
    await expect(captureDownload(bytes.subarray(0, -1), join(root, 'saved'), receipt, emitted, expected)).rejects.toThrow(/size/u)
  })

  it('fails exclusively on path reuse rather than overwrite a clear baseline', async () => {
    const bytes = Buffer.from('same-size-old'), next = Buffer.from('same-size-new'), output = join(root, 'baseline')
    const a = identity(bytes, 'clear'), b = identity(next, 'zero')
    await captureDownload(bytes, output, a.receipt, a.emitted, a.expected)
    await expect(captureDownload(next, output, b.receipt, b.emitted, b.expected)).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(output)).toEqual(bytes)
  })
})

describe('clear/zero/disabled/positive read the correct scale and format', () => {
  it.each(matrix)('$scale% $format survives repeated filename reuse and retains real positive pixel differences', async ({ scale, format }) => {
    const bytes = await picture(scale, format), positive = await picture(scale, format, true)
    const clear = await item(bytes, 'clear', scale, format)
    // Match the UI order: backing first, then zero, full backing and disabled.
    const backed = await item(positive, 'backed', scale, format)
    const zero = await item(bytes, 'zero', scale, format)
    const full = await item(positive, 'full', scale, format)
    const disabled = await item(bytes, 'disabled', scale, format)
    for (const candidate of [zero, disabled]) {
      const result = await compareIAmBackingReadbacks(clear, candidate)
      expect(result.hashEqual).toBe(true)
      expect(result.pixels).toMatchObject({ changed: 0, alphaChanged: 0, maxChannelError: 0 })
      expect(result.first.path).toBe(clear.exportPath)
      expect(result.second.path).toBe(candidate.exportPath)
      expect(result.first.id).toBe('clear')
      expect(result.second.id).toBe(candidate.readback.id)
    }
    for (const candidate of [backed, full]) {
      const result = await compareIAmBackingReadbacks(clear, candidate)
      expect(result.hashEqual).toBe(false)
      expect(result.pixels.substantive).toBeGreaterThan(0)
    }
    for (const sample of [clear, backed, zero, full, disabled]) {
      expect(hash(await readFile(sample.exportPath))).toBe(sample.verified.hash)
    }
  })

  it.each(matrix)('$scale% $format detects overwriting the retained file after its verified hash was recorded', async ({ scale, format }) => {
    const bytes = await picture(scale, format), positive = await picture(scale, format, true)
    const clear = await item(bytes, 'clear', scale, format), zero = await item(bytes, 'zero', scale, format)
    await writeFile(clear.exportPath, positive)
    await expect(compareIAmBackingReadbacks(clear, zero)).rejects.toThrow(/Retained file changed/u)
    // Failure evidence survives: no internal finally unlinks the offending pair.
    expect(await readFile(clear.exportPath)).toEqual(positive)
    expect(await readFile(zero.exportPath)).toEqual(bytes)
  })

  it('rejects aliased records and shared artifact paths', async () => {
    const bytes = await picture(75, 'png'), clear = await item(bytes, 'clear', 75, 'png')
    const zero = await item(bytes, 'zero', 75, 'png')
    await expect(compareIAmBackingReadbacks(clear, clear)).rejects.toThrow(/itself/u)
    await expect(compareIAmBackingReadbacks(clear, { ...zero, exportPath: clear.exportPath })).rejects.toThrow(/distinct immutable paths/u)
  })

  it.each(['scale', 'format'] as const)('rejects the wrong clear %s instead of comparing a native-size archive', async (key) => {
    const bytes = await picture(75, 'jpeg'), clear = await item(bytes, 'clear', 75, 'jpeg')
    const zero = await item(bytes, 'zero', 75, 'jpeg')
    const wrong = { ...clear, options: { ...clear.options, [key]: key === 'scale' ? 100 : 'png' } }
    await expect(compareIAmBackingReadbacks(wrong, zero)).rejects.toThrow(/baseline/u)
  })

  it('rejects a reused verified record even when its artifact is intact', async () => {
    const bytes = await picture(75, 'jpeg'), clear = await item(bytes, 'clear', 75, 'jpeg')
    const zero = await item(bytes, 'zero', 75, 'jpeg')
    await expect(compareIAmBackingReadbacks(clear, { ...zero, verified: { ...zero.verified, hash: 'old hash' } }))
      .rejects.toThrow(/Verified hash belongs to another download/u)
  })
})
