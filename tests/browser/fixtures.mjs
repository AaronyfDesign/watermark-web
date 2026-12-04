import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import sharp from 'sharp'
import exifr from 'exifr'

// Standalone Node ESM: intentionally import no application layout/decoder code.
const BACKGROUND = { r: 252, g: 252, b: 250 }
const RGB_BACKGROUND = [252, 252, 250]
const SEED = 0x5eed0505
const STRICT = { failOn: 'warning', limitInputPixels: 64_000_000 }
const PRIVATE_MARKER = 'P07-PRIVATE-METADATA-SYNTHETIC'
// Satisfy both decimal MB and binary MiB interpretations of the 15–25 MB case.
const LARGE_MIN = 15 * 1024 ** 2
const LARGE_MAX = 25_000_000
const GRID = [0.08, 0.3, 0.5, 0.7, 0.92]
const COLORS = [
  [220, 42, 54], [87, 128, 173], [207, 146, 87], [132, 73, 142], [38, 181, 74],
  [58, 126, 110], [192, 91, 59], [93, 77, 163], [165, 180, 71], [62, 145, 190],
  [181, 133, 168], [70, 94, 130], [226, 156, 46], [105, 155, 98], [143, 68, 88],
  [113, 169, 178], [168, 110, 75], [83, 65, 110], [204, 119, 131], [135, 149, 65],
  [34, 79, 222], [184, 166, 124], [61, 123, 139], [155, 88, 170], [246, 191, 28],
]

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function sizeOf(info) {
  return { width: info.width, height: info.height }
}

function metadataSummary(metadata) {
  return {
    ...sizeOf(metadata), format: metadata.format, space: metadata.space,
    channels: metadata.channels, hasAlpha: metadata.hasAlpha,
    orientation: metadata.orientation ?? null, pages: metadata.pages ?? 1,
    autoOrient: metadata.autoOrient ?? null,
    exifBytes: metadata.exif?.length ?? 0, xmpBytes: metadata.xmp?.length ?? 0,
    iptcBytes: metadata.iptc?.length ?? 0, iccBytes: metadata.icc?.length ?? 0,
    // GPS is carried by EXIF/XMP; neither container may survive an export.
    gpsContainerPresent: Boolean(metadata.exif?.length || metadata.xmp?.length),
  }
}

function pattern(width, height, { seed = SEED, noise = 0, alpha = false, tone } = {}) {
  const channels = alpha ? 4 : 3
  const data = Buffer.alloc(width * height * channels)
  let state = seed >>> 0
  for (let y = 0; y < height; y += 1) {
    const row = Math.min(4, Math.floor(y * 5 / height))
    for (let x = 0; x < width; x += 1) {
      const column = Math.min(4, Math.floor(x * 5 / width))
      const cell = row * 5 + column
      const color = COLORS[cell]
      const corner = (row === 0 || row === 4) && (column === 0 || column === 4)
      const amount = corner ? 0 : noise
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      const offset = (y * width + x) * channels
      for (let channel = 0; channel < 3; channel += 1) {
        let value = color[channel]
        if (tone === 'light') value = 218 + Math.round(value * 36 / 255)
        if (tone === 'dark') value = 3 + Math.round(value * 35 / 255)
        if (tone === 'saturated') value = value >= Math.max(...color) ? 255 : 0
        const random = (state >>> (channel * 8)) & 255
        data[offset + channel] = Math.round(value * (1 - amount) + random * amount)
      }
      if (alpha) data[offset + 3] = [0, 64, 128, 192, 255][(column + 2 * row) % 5]
    }
  }
  return { data, raw: { width, height, channels } }
}

function privateMetadata(image, orientation) {
  return image.withMetadata({ orientation }).withExif({
    IFD0: {
      Make: 'P07 SYNTHETIC', Model: 'Deterministic fixture',
      ImageDescription: PRIVATE_MARKER, Copyright: PRIVATE_MARKER,
    },
    IFD2: {
      DateTimeOriginal: '2026:12:02 12:34:56', FNumber: '28/10',
      ExposureTime: '1/125', ISOSpeedRatings: '200', FocalLength: '50/1',
    },
    IFD3: {
      GPSLatitudeRef: 'N', GPSLatitude: '12/1 20/1 42/1',
      GPSLongitudeRef: 'E', GPSLongitude: '67/1 53/1 24/1',
    },
  }).withXmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:description="${PRIVATE_MARKER}"/></rdf:RDF></x:xmpmeta>`)
}

function encodePattern(pixels, format, { quality = 94, orientation, privateData = false } = {}) {
  let image = sharp(pixels.data, { raw: pixels.raw })
  if (privateData) image = privateMetadata(image, orientation ?? 1)
  else if (orientation !== undefined) image = image.withMetadata({ orientation })
  if (format === 'jpeg') return image.jpeg({ quality, chromaSubsampling: '4:2:0' }).toBuffer()
  if (format === 'png') return image.png({ compressionLevel: 9 }).toBuffer()
  assert.equal(format, 'webp', 'Unsupported fixture encoder')
  return image.webp({ quality, effort: 4 }).toBuffer()
}

async function largeJpeg() {
  const pixels = pattern(6000, 4000, { noise: 0.6 })
  let low = 40
  let high = 100
  let quality = 92
  const attempts = []
  while (low <= high) {
    const bytes = await encodePattern(pixels, 'jpeg', { quality, orientation: 1, privateData: true })
    attempts.push({ quality, size: bytes.length })
    if (bytes.length >= LARGE_MIN && bytes.length <= LARGE_MAX) return { bytes, quality }
    if (bytes.length < LARGE_MIN) low = quality + 1
    else high = quality - 1
    quality = Math.floor((low + high) / 2)
  }
  assert.fail(`Real JPEG encoding did not reach the size interval: ${JSON.stringify(attempts)}`)
}

async function writeFixture(root, name, bytes, details = {}) {
  const path = join(root, name)
  // Re-running is safe, but never overwrite an unrelated file in a caller's directory.
  try {
    await writeFile(path, bytes, { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    assert.equal(hash(await readFile(path)), hash(bytes), `Existing fixture differs: ${path}`)
  }
  const base = { name, path, size: bytes.length, hash: hash(bytes), seed: SEED }
  if (details.valid === false) {
    const jpegSignature = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    assert.equal(jpegSignature, details.validSignature)
    await assert.rejects(() => sharp(bytes, STRICT).raw().toBuffer(), `${name} must fail full decoding`)
    await assert.rejects(() => sharp(bytes, { failOn: 'none' }).raw().toBuffer(), `${name} must also fail tolerant decoding`)
    return { ...base, width: null, height: null, orientation: null, ...details }
  }
  const metadata = await sharp(bytes, STRICT).metadata()
  // This executes the decoder, not just the metadata parser; it is also the
  // authoritative dimension/orientation reference (including square images).
  const { info } = await sharp(bytes, STRICT).autoOrient().raw().toBuffer({ resolveWithObject: true })
  if (metadata.autoOrient) assert.deepEqual(sizeOf(info), metadata.autoOrient)
  if (details.privateMetadata) {
    assert.ok(metadata.exif?.length && metadata.xmp?.length, `${name}: missing private metadata`)
    assert.equal(metadata.orientation, details.expectedOrientation)
  }
  // Read the actual encoded source, independently of application formatting.
  // These fixtures intentionally carry fictional metadata, never camera originals.
  // sharp extracts the source EXIF container for JPEG/PNG/WebP; exifr 7 has no
  // WebP container reader. Parse the actual TIFF payload rather than app output.
  const tiff = metadata.exif?.subarray(metadata.exif.subarray(0, 6).toString() === 'Exif\0\0' ? 6 : 0)
  const rawExif = tiff ? await exifr.parse(tiff, { pick: ['Orientation', 'DateTimeOriginal', 'Make', 'Model', 'FocalLength', 'FNumber', 'ExposureTime', 'ISO'],
    reviveValues: false, translateValues: false, gps: false, xmp: false }) ?? {} : {}
  const exifContent = { photographedAt: '', equipment: '', focalLength: '', aperture: '', shutterSpeed: '', iso: '' }
  if (details.privateMetadata) {
    assert.deepEqual(rawExif, { Orientation: details.expectedOrientation, DateTimeOriginal: '2026:12:02 12:34:56',
      Make: 'P07 SYNTHETIC', Model: 'Deterministic fixture', FocalLength: 50, FNumber: 2.8, ExposureTime: 1 / 125, ISO: 200 })
    Object.assign(exifContent, { photographedAt: '2026.12.02 12:34:56', equipment: 'P07 SYNTHETIC Deterministic fixture',
      focalLength: '50mm', aperture: 'f/2.8', shutterSpeed: '1/125', iso: 'ISO200' })
  } else assert.deepEqual(rawExif, {}, `${name}: unexpected EXIF in metadata-free sample`)
  return {
    ...base, valid: true, ...details, ...sizeOf(info), rawExif, exifContent,
    encodedWidth: metadata.width, encodedHeight: metadata.height,
    orientation: metadata.orientation ?? 1, format: metadata.format,
    mimeType: `image/${metadata.format}`, metadata: metadataSummary(metadata),
  }
}

/**
 * Create 18 deterministic cases in an EXISTING caller-owned directory outside
 * this repository. No network, app imports, manifests or auxiliary files.
 * width/height are DISPLAY dimensions from sharp.autoOrient(); encodedWidth /
 * encodedHeight retain the stored raster size. Absent EXIF => orientation 1,
 * metadata.orientation null. Invalid cases have null sizes and valid:false.
 * Same-root reruns accept identical bytes, otherwise reject rather than overwrite.
 * The caller owns removal of the directory. Large images are encoded sequentially.
 */
export async function createFixtures(root) {
  assert.equal(typeof root, 'string', 'root must be a directory path')
  const directory = await realpath(root)
  assert.ok((await stat(directory)).isDirectory(), 'root must already be a directory')
  const repository = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
  const relation = relative(repository, directory)
  assert.ok(relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation), 'Fixtures must live outside the repository')
  const fixtures = []
  const add = async (name, bytes, details) => {
    const fixture = await writeFixture(directory, name, bytes, details)
    fixtures.push(fixture)
    return fixture
  }
  const large = await largeJpeg()
  await add('landscape-6000x4000.jpg', large.bytes, {
    category: 'large', encoderQuality: large.quality, privateMetadata: true,
    expectedOrientation: 1, sizeRange: { min: LARGE_MIN, max: LARGE_MAX },
  })
  await add('portrait-4000x6000.jpg', await encodePattern(pattern(4000, 6000), 'jpeg'), { category: 'portrait' })
  await add('transparent-4000x4000.png', await encodePattern(pattern(4000, 4000, { alpha: true }), 'png'), { category: 'alpha' })
  const orientationPixels = pattern(1200, 800)
  for (const orientation of [1, 3, 6, 8]) {
    await add(`orientation-${orientation}-1200x800.jpg`, await encodePattern(orientationPixels, 'jpeg', {
      orientation, privateData: true,
    }), { category: 'orientation', expectedOrientation: orientation, privateMetadata: true })
  }
  await add('orientation-6-square-1000x1000.jpg', await encodePattern(pattern(1000, 1000), 'jpeg', {
    orientation: 6, privateData: true,
  }), { category: 'orientation-square', expectedOrientation: 6, privateMetadata: true })
  const noExif = await encodePattern(orientationPixels, 'jpeg')
  const clean = await add('no-exif.jpg', noExif, { category: 'no-exif' })
  assert.equal(clean.metadata.exifBytes, 0, 'The no-EXIF case must actually be metadata-free')
  assert.equal(clean.metadata.xmpBytes, 0)
  for (const [name, background] of [['black', '#000000'], ['white', '#FFFFFF'], ['solid', '#3B8276']]) {
    const bytes = await sharp({ create: { width: 960, height: 640, channels: 3, background } })
      .jpeg({ quality: 94, chromaSubsampling: '4:4:4' }).toBuffer()
    await add(`${name}.jpg`, bytes, { category: name, color: background })
  }
  for (const tone of ['light', 'dark', 'saturated']) {
    await add(`${tone}.jpg`, await encodePattern(pattern(960, 640, { tone }), 'jpeg'), { category: tone })
  }
  await add('sample.webp', await encodePattern(orientationPixels, 'webp'), { category: 'webp' })
  // Truncate before SOF/SOS: a partial scan can otherwise be accepted by a
  // tolerant decoder and silently filled with grey rather than fail import.
  await add('corrupt-valid-signature.jpg', noExif.subarray(0, 64), {
    valid: false, format: 'jpeg', mimeType: 'image/jpeg', category: 'corrupt',
    validSignature: true, expectedFailure: 'decode',
  })
  await add('disguised-invalid.jpg', Buffer.from('P07 deterministic non-image data, not a JPEG.\n'), {
    valid: false, format: 'invalid', mimeType: 'image/jpeg', category: 'disguised',
    validSignature: false, expectedFailure: 'signature',
  })
  assert.equal(fixtures.length, 18)
  assert.ok(fixtures.reduce((sum, fixture) => sum + fixture.size, 0) < 32 * 1024 ** 2, 'Fixture matrix exceeded its disk budget')
  return fixtures
}

async function inputBytes(input) {
  if (Buffer.isBuffer(input)) return input
  if (input instanceof Uint8Array) return Buffer.from(input)
  if (typeof input === 'string' || input instanceof URL) return readFile(input)
  assert.ok(input && typeof input.path === 'string', 'Expected a path, file URL, Buffer, Uint8Array or fixture record')
  return readFile(input.path)
}

/** Bind a single disk read to the current action's Blob and receipt before use.
 * Exclusive writes make path reuse fail, rather than silently replace a baseline. */
export async function captureDownload(input, target, receipt, emitted, expected) {
  assert.equal(emitted.id, expected.id, 'Download belongs to another action')
  assert.equal(emitted.error, undefined, 'Browser Blob digest/click failed')
  assert.equal(emitted.filename, expected.filename, 'Download filename/action mismatch')
  assert.equal(receipt.exportFilename, expected.filename, 'Stale receipt filename')
  assert.equal(receipt.exportFormat, expected.format, 'Stale receipt format')
  assert.equal(emitted.format, expected.format, 'Blob format/action mismatch')
  assert.equal(receipt.exportCanvas, expected.canvas, 'Stale receipt scale/dimensions')
  assert.equal(receipt.exportPhoto, expected.canvas, 'Stale receipt photo dimensions')
  assert.equal(Number(receipt.exportBytes), emitted.size, 'Receipt/Blob size mismatch')
  const bytes = await inputBytes(input)
  assert.equal(bytes.length, emitted.size, 'Incomplete or stale download size')
  const digest = hash(bytes)
  assert.equal(digest, emitted.hash, 'Downloaded bytes do not belong to this Blob/action')
  await writeFile(target, bytes, { flag: 'wx' })
  return { bytes, identity: { ...expected, path: target, size: bytes.length, hash: digest, emitted: { ...emitted } } }
}

async function decode(bytes, { orient = false, flatten = false } = {}) {
  const metadata = await sharp(bytes, STRICT).metadata()
  assert.equal(metadata.pages ?? 1, 1, 'Animated/multi-page input is not a single photograph')
  let image = sharp(bytes, STRICT)
  if (orient) image = image.autoOrient()
  image = image.toColourspace('srgb')
  image = flatten ? image.flatten({ background: BACKGROUND }).removeAlpha() : image.ensureAlpha()
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true })
  assert.equal(info.channels, flatten ? 3 : 4)
  assert.equal(data.length, info.width * info.height * info.channels, 'Incomplete decoded raster')
  return { data, info, metadata }
}

/** Decode the committed WebP independently; the browser separately checks served bytes. */
export async function verifyCoverAsset(input, { width, height, size } = {}) {
  const bytes = await inputBytes(input)
  const image = await decode(bytes)
  assert.equal(image.metadata.format, 'webp')
  assert.deepEqual(sizeOf(image.info), { width, height })
  if (size !== undefined) {
    assert.equal(bytes.length, size)
    assert.ok(bytes.length >= 100_000 && bytes.length <= 200_000)
  }
  for (const key of ['exif', 'xmp', 'iptc', 'icc']) assert.ok(!image.metadata[key]?.length, `Cover retained ${key}`)
  assert.equal(image.metadata.orientation, undefined)
  return { size: bytes.length, hash: hash(bytes), metadata: metadataSummary(image.metadata) }
}

function assertOpaque(image, label) {
  for (let offset = 3; offset < image.data.length; offset += 4) {
    if (image.data[offset] !== 255) assert.fail(`${label}: transparent pixel at ${Math.floor(offset / 4)}`)
  }
}

function normalizedFormat(format) {
  assert.equal(typeof format, 'string', 'format must be a string')
  const normalized = format.toLowerCase().replace(/^image\//u, '').replace(/^jpg$/u, 'jpeg')
  assert.ok(['jpeg', 'png'].includes(normalized), 'Only JPEG and PNG exports are supported')
  return normalized
}

function assertContainer(bytes, format) {
  if (format === 'jpeg') {
    assert.deepEqual([...bytes.subarray(0, 3)], [255, 216, 255], 'JPEG signature mismatch')
    assert.deepEqual([...bytes.subarray(-2)], [255, 217], 'JPEG must end with an EOI marker')
  } else {
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'PNG signature mismatch')
    let offset = 8
    let ended = false
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset)
      const type = bytes.toString('ascii', offset + 4, offset + 8)
      assert.ok(offset + length + 12 <= bytes.length, `Truncated PNG ${type} chunk`)
      assert.ok(!['eXIf', 'iTXt', 'tEXt', 'zTXt'].includes(type), `Export contains metadata chunk ${type}`)
      offset += length + 12
      if (type === 'IEND') {
        assert.equal(length, 0, 'Invalid PNG IEND')
        ended = true
        break
      }
    }
    assert.ok(ended && offset === bytes.length, 'Missing PNG IEND or trailing data')
  }
  for (const token of [PRIVATE_MARKER, 'Exif\0\0', 'http://ns.adobe.com/xap/1.0/', 'http://ns.adobe.com/xmp/extension/', '<x:xmpmeta']) {
    assert.ok(!bytes.includes(Buffer.from(token)), `Export retained metadata marker ${JSON.stringify(token)}`)
  }
}

function rectangle(width, height, u, v, edge) {
  const w = Math.min(width, edge)
  const h = Math.min(height, edge)
  return {
    x: Math.max(0, Math.min(width - w, Math.round(u * (width - 1)) - Math.floor(w / 2))),
    y: Math.max(0, Math.min(height - h, Math.round(v * (height - 1)) - Math.floor(h / 2))),
    width: w, height: h,
  }
}

function mean(image, rect) {
  const { width, height, channels } = image.info
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0
    && rect.x + rect.width <= width && rect.y + rect.height <= height, 'Sampling rectangle is outside the image')
  const sums = [0, 0, 0]
  for (let y = rect.y; y < rect.y + rect.height; y += 1) {
    for (let x = rect.x; x < rect.x + rect.width; x += 1) {
      const offset = (y * width + x) * channels
      for (let channel = 0; channel < 3; channel += 1) sums[channel] += image.data[offset + channel]
    }
  }
  return sums.map((value) => value / (rect.width * rect.height))
}

function sample(name, referenceMean, actualMean, rect) {
  const errors = referenceMean.map((value, channel) => Math.abs(value - actualMean[channel]))
  return {
    name, rect, referenceMean, actualMean, channelErrors: errors,
    meanError: errors.reduce((sum, error) => sum + error, 0) / 3,
    maxChannelError: Math.max(...errors),
  }
}

function assertSamples(regions, limits, label) {
  assert.ok(regions.length, `${label}: no samples`)
  const meanError = regions.reduce((sum, region) => sum + region.meanError, 0) / regions.length
  const maxChannelError = Math.max(...regions.map((region) => region.maxChannelError))
  const failed = regions.filter((region) => region.meanError > limits.regionMean || region.maxChannelError > limits.channel)
  assert.ok(!failed.length && meanError <= limits.mean,
    `${label}: ${JSON.stringify({ limits, meanError, maxChannelError, failed })}`)
  return { meanError, maxChannelError, limits, regions }
}

function pixelLimits(format, quality) {
  if (format === 'png') return { mean: 1.4, regionMean: 2, channel: 4 }
  if (quality >= 85) return { mean: 2, regionMean: 3, channel: 7 }
  if (quality >= 60) return { mean: 4, regionMean: 6, channel: 12 }
  if (quality >= 30) return { mean: 7, regionMean: 10, channel: 20 }
  return { mean: 12, regionMean: 18, channel: 32 }
}

function frameSamples(image, photo, format) {
  const regions = []
  // A narrow JPEG side can share an entire 16 px MCU with the photograph.
  // Only sample it when a full MCU separates the patch from either edge;
  // narrow frames still have mandatory top/bottom blank-strip assertions.
  const sideWidth = format === 'jpeg' ? photo.x >= 48 ? photo.x - 32 : 0 : Math.floor(photo.x / 2)
  if (sideWidth > 0) {
    for (const v of [0.15, 0.5, 0.85]) {
      const rect = rectangle(photo.x, photo.height, 0.5, v, Math.min(32, sideWidth))
      for (const [name, x] of [['left', rect.x], ['right', photo.x + photo.width + rect.x]]) {
        const area = { ...rect, x, y: rect.y + photo.y }
        regions.push(sample(`${name}-${v}`, RGB_BACKGROUND, mean(image, area), area))
      }
    }
  }
  // Blank strips away from the title, timestamp, palette and footer text.
  const edge = Math.min(32, Math.floor(photo.width * 0.008))
  if (edge > 0) {
    const x = Math.floor((image.info.width - edge) / 2)
    for (const [name, y] of [['top', edge], ['bottom', image.info.height - edge * 2]]) {
      const area = { x, y, width: edge, height: edge }
      regions.push(sample(name, RGB_BACKGROUND, mean(image, area), area))
    }
  }
  return regions
}

/**
 * source/downloaded: fixture record, file path/URL or encoded bytes.
 * source.width/height, when supplied, MUST be oriented original dimensions;
 * they are cross-checked against a full sharp.autoOrient() decode, never used
 * as a substitute for it. Downloaded pixels are deliberately NOT auto-oriented.
 * Throws on every decode/layout/privacy/opacity/pixel failure. Resolves a JSON-
 * serializable receipt. quality is the requested encoder setting used to choose
 * tolerances, NOT an assertion that JPEG stores/reveals that numeric setting.
 */
export async function verifyExport(source, downloaded, { scale = 100, format = 'jpeg', quality = 92 } = {}) {
  assert.ok([100, 75, 50, 25].includes(scale), 'scale must be 100, 75, 50 or 25')
  assert.ok(Number.isInteger(quality) && quality >= 10 && quality <= 100, 'quality must be an integer in [10, 100]')
  const expectedFormat = normalizedFormat(format)
  const sourceBytes = await inputBytes(source)
  const original = await decode(sourceBytes, { orient: true, flatten: true })
  const orientedSize = sizeOf(original.info)
  if (original.metadata.autoOrient) assert.deepEqual(orientedSize, original.metadata.autoOrient)
  if (source && !Buffer.isBuffer(source) && typeof source === 'object') {
    for (const key of ['width', 'height']) {
      if (source[key] !== undefined) assert.equal(source[key], orientedSize[key], `source.${key} must be the oriented original size`)
    }
  }
  const width = Math.max(1, Math.round(orientedSize.width * scale / 100))
  const height = Math.max(1, Math.round(orientedSize.height * scale / 100))
  const side = Math.round(width * 30 / 1000)
  const header = Math.round(width * 185 / 1000)
  const footer = Math.round(width * 197 / 1000)
  const photo = { x: side, y: header, width, height }
  const canvas = { width: width + 2 * side, height: height + header + footer }
  const bytes = await inputBytes(downloaded)
  assertContainer(bytes, expectedFormat)
  const output = await decode(bytes)
  assert.equal(output.metadata.format, expectedFormat, 'Decoded format does not match requested format')
  assert.deepEqual(sizeOf(output.info), canvas, 'Export canvas dimensions differ from original-based layout')
  assert.equal(output.metadata.orientation, undefined, 'Export must not rely on an EXIF orientation tag')
  for (const key of ['exif', 'xmp', 'iptc']) assert.ok(!output.metadata[key]?.length, `Export retained ${key.toUpperCase()}`)
  assertOpaque(output, 'Export')
  let reference = original
  if (width !== orientedSize.width || height !== orientedSize.height) {
    const { data, info } = await sharp(original.data, { raw: original.info })
      .resize(width, height, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
      .raw().toBuffer({ resolveWithObject: true })
    reference = { data, info }
  }
  const edge = Math.max(1, Math.min(64, Math.round(Math.min(width, height) * 0.04)))
  const regions = []
  for (const [row, v] of GRID.entries()) {
    for (const [column, u] of GRID.entries()) {
      const area = rectangle(width, height, u, v, edge)
      const outputArea = { ...area, x: photo.x + area.x, y: photo.y + area.y }
      const corner = (row === 0 || row === GRID.length - 1) && (column === 0 || column === GRID.length - 1)
      regions.push(sample(`${corner ? 'corner' : 'interior'}-${row}-${column}`,
        mean(reference, area), mean(output, outputArea), outputArea))
    }
  }
  const pixels = assertSamples(regions, pixelLimits(expectedFormat, quality), 'Photo block means')
  const borderRegions = frameSamples(output, photo, expectedFormat)
  const borderLimits = expectedFormat === 'png' ? { mean: 0, regionMean: 0, channel: 0 }
    : quality >= 85 ? { mean: 2, regionMean: 2.5, channel: 4 } : { mean: 8, regionMean: 10, channel: 16 }
  const frame = borderRegions.length ? assertSamples(borderRegions, borderLimits, 'Frame background') : null
  return {
    size: bytes.length, hash: hash(bytes), hashAlgorithm: 'sha256',
    format: expectedFormat, scale, qualityRequested: quality,
    source: { size: sourceBytes.length, hash: hash(sourceBytes), metadata: metadataSummary(original.metadata) },
    orientedSize, photo, canvas, metadata: metadataSummary(output.metadata),
    pixels: { reference: 'sharp.autoOrient(), sRGB, alpha over #FCFCFA; centered block means', ...pixels },
    frame,
  }
}

// Independent Poetry text regions, expressed against the oriented photo width.
// These crops exclude the photo and palette: whole-canvas averages can hide stale text.
function poetryTextRegions({ width, height }) {
  const side = Math.round(width * 0.03), bottom = Math.round(width * 0.185) + height
  const area = (x, y, w, h) => ({ left: Math.floor(x) - 2, top: Math.floor(y) - 2,
    width: Math.ceil(x + w) - Math.floor(x) + 4, height: Math.ceil(y + h) - Math.floor(y) + 4 })
  return {
    title: area(side, width * 0.067, width, width * 0.05),
    photographedAt: area(side, width * 0.12, width, width * 0.06),
    equipment: area(side + width * 0.5, bottom + width * 0.056, width * 0.5, width * 0.054),
    parameters: area(side + width * 0.5, bottom + width * 0.112, width * 0.5, width * 0.06),
  }
}

// P10 real 1272x1258 captures: 885 / 1,508,672 outside pixels differ;
// 884 have RGB max=1, one max=2, alpha is identical. Bound the exception to
// <=0.1% pixels and <=2 RGB levels; never apply it to the legacy whole-image oracle.
const READBACK_NOISE = Object.freeze({ maxChannelError: 2, maxChangedPixelFraction: 0.001, maxAlphaError: 0 })
// P10 second production run (coordination/p10-evidence/production-p10/report.json):
// I AM upper, 75% PNG 3000x3000, clear versus 0% backing failed exact equivalence:
// only 21 / 9,000,000 pixels differed (RGB <=1, alphaChanged=21, maxAlphaError=1).
// Each export had already passed verifyIAmExport, including exact transparent-source
// 0/128/255 samples. Opt in ONLY for scaled I AM equivalence, never those source
// samples, Poetry or 100% exports. No whole-region alpha change is permitted.
const SCALED_ALPHA_ROUNDING = Object.freeze({ ...READBACK_NOISE, maxAlphaError: 1, maxAlphaChangedPixelFraction: 0.00001 })

function rasterDifference(first, second, { region, outside = false, premultiplied = false } = {}) {
  assert.deepEqual(sizeOf(first.info), sizeOf(second.info))
  assert.equal(first.info.channels, 4)
  assert.equal(second.info.channels, 4)
  const stats = { pixels: 0, changed: 0, substantive: 0, ink: 0, changedInk: 0,
    maxChannelError: 0, meanChannelError: 0, alphaChanged: 0, maxAlphaError: 0, histogram: {} }
  let totalError = 0
  for (let y = 0; y < second.info.height; y++) for (let x = 0; x < second.info.width; x++) {
    const inside = !region || (x >= region.left && x < region.left + region.width && y >= region.top && y < region.top + region.height)
    if (outside ? inside : !inside) continue
    const offset = (y * second.info.width + x) * 4
    const alphaError = Math.abs(first.data[offset + 3] - second.data[offset + 3])
    stats.pixels++
    stats.alphaChanged += Number(alphaError !== 0)
    stats.maxAlphaError = Math.max(stats.maxAlphaError, alphaError)
    let error = 0
    for (let channel = 0; channel < 3; channel++) {
      const a = first.data[offset + channel] * (premultiplied ? first.data[offset + 3] / 255 : 1)
      const b = second.data[offset + channel] * (premultiplied ? second.data[offset + 3] / 255 : 1)
      const delta = Math.abs(a - b)
      error = Math.max(error, delta)
      totalError += delta
    }
    // Ceil only histogram buckets; all limits use the unrounded error.
    const bucket = Math.ceil(error)
    stats.histogram[bucket] = (stats.histogram[bucket] ?? 0) + 1
    stats.changed += Number(error > 0)
    stats.substantive += Number(error > READBACK_NOISE.maxChannelError)
    stats.maxChannelError = Math.max(stats.maxChannelError, error)
    const ink = second.data[offset] < 220 && second.data[offset + 1] < 220 && second.data[offset + 2] < 220
    stats.ink += Number(ink)
    stats.changedInk += Number(ink && error > READBACK_NOISE.maxChannelError)
  }
  assert.ok(stats.pixels > 0, 'Empty pixel comparison region')
  stats.changedPixelFraction = stats.changed / stats.pixels
  stats.alphaChangedPixelFraction = stats.alphaChanged / stats.pixels
  stats.meanChannelError = totalError / (stats.pixels * 3)
  return stats
}

function assertReadbackNoise(stats, label, alphaMode = 'exact') {
  assert.ok(['exact', 'scaled-rounding'].includes(alphaMode), 'Unknown PNG alpha comparison mode')
  const limits = alphaMode === 'scaled-rounding' ? SCALED_ALPHA_ROUNDING : READBACK_NOISE
  const evidence = JSON.stringify({ stats, limits, alphaMode })
  if (alphaMode === 'exact') assert.equal(stats.alphaChanged, 0, `${label}: alpha must remain exact; ${evidence}`)
  else {
    assert.ok(stats.maxAlphaError <= limits.maxAlphaError, `${label}: alpha difference exceeds scaled rounding; ${evidence}`)
    assert.ok(stats.alphaChangedPixelFraction <= limits.maxAlphaChangedPixelFraction, `${label}: alpha rounding fraction exceeded; ${evidence}`)
  }
  assert.ok(stats.maxChannelError <= READBACK_NOISE.maxChannelError, `${label}: RGB difference exceeds readback noise; ${evidence}`)
  assert.ok(stats.changedPixelFraction <= READBACK_NOISE.maxChangedPixelFraction, `${label}: noise fraction exceeded; ${evidence}`)
  return { ...stats, limits }
}

/** EACH field must change real ink, not only low-bit noise; alpha stays exact everywhere. */
export async function verifyPoetryTextEdit(before, after, photo, key) {
  const first = await decode(await inputBytes(before)), second = await decode(await inputBytes(after))
  assert.equal(first.metadata.format, 'png')
  assert.equal(second.metadata.format, 'png')
  assert.deepEqual(sizeOf(first.info), sizeOf(second.info))
  assertOpaque(first, 'Poetry before edit')
  assertOpaque(second, 'Poetry after edit')
  assert.ok(['photographedAt', 'equipment', 'focalLength', 'aperture', 'shutterSpeed', 'iso'].includes(key))
  const region = poetryTextRegions(photo)[['photographedAt', 'equipment'].includes(key) ? key : 'parameters']
  const inside = rasterDifference(first, second, { region })
  const outside = assertReadbackNoise(rasterDifference(first, second, { region, outside: true }), `${key}: outside text region`)
  assert.equal(inside.alphaChanged, 0, `${key}: alpha changed inside text region`)
  assert.ok(inside.substantive >= 5, `${key}: edited text did not change real pixels above the noise floor; ${JSON.stringify(inside)}`)
  assert.ok(inside.ink >= 5 && inside.changedInk >= 5, `${key}: edited text has no changed ink; ${JSON.stringify(inside)}`)
  return { key, region, changed: inside.substantive, ink: inside.ink, inside, outside, beforeHash: hash(first.data), afterHash: hash(second.data) }
}

/** Re-read the exact retained pair, rejecting overwritten paths/stale records.
 * No resizing, blur, or noise allowance: return the complete raster difference. */
export async function compareIAmBackingReadbacks(clear, current) {
  assert.notEqual(clear.readback.id, current.readback.id, 'Do not compare an action with itself')
  const paths = [clear, current].map((item) => item.exportPath ?? item.downloadPath)
  assert.ok(paths.every((path) => typeof path === 'string'), 'Retain every scale/format before equivalence checks')
  assert.notEqual(paths[0], paths[1], 'Clear and current must have distinct immutable paths')
  assert.equal(clear.options.scale, current.options.scale, 'Wrong clear baseline scale')
  assert.equal(clear.options.format, current.options.format, 'Wrong clear baseline format')
  const images = [], records = []
  for (const [index, item] of [clear, current].entries()) {
    const bytes = await inputBytes(paths[index]), digest = hash(bytes)
    assert.equal(digest, item.readback.hash, 'Retained file changed since this action')
    assert.equal(digest, item.verified.hash, 'Verified hash belongs to another download')
    assert.equal(bytes.length, item.verified.size)
    const image = await decode(bytes)
    assert.equal(image.metadata.format, item.options.format)
    assert.deepEqual(sizeOf(image.info), item.verified.canvas)
    images.push(image)
    records.push({ id: item.readback.id, path: paths[index], hash: digest, size: bytes.length, ...sizeOf(image.info) })
  }
  const pixels = rasterDifference(images[0], images[1], { premultiplied: current.options.format === 'png' })
  return { first: records[0], second: records[1], hashEqual: records[0].hash === records[1].hash, pixels }
}

/** Same-size PNG equivalence, exact alpha by default; scaled I AM rounding is explicit and sparse. */
export async function comparePngReadback(firstInput, secondInput, { premultiplied = false, alphaMode = 'exact' } = {}) {
  const a = await inputBytes(firstInput), b = await inputBytes(secondInput)
  const first = await decode(a), second = await decode(b)
  assert.equal(first.metadata.format, 'png')
  assert.equal(second.metadata.format, 'png')
  const pixels = assertReadbackNoise(rasterDifference(first, second, { premultiplied }), 'PNG visual equivalence', alphaMode)
  return { first: { hash: hash(a), ...sizeOf(first.info) }, second: { hash: hash(b), ...sizeOf(second.info) },
    hashEqual: hash(a) === hash(b), alphaMode,
    mode: `${premultiplied ? 'premultiplied-rgb' : 'rgb'}-${alphaMode === 'exact' ? 'exact-alpha' : 'scaled-alpha-rounding'}`, pixels }
}

/** Compare every text crop, in addition to the unchanged whole-frame/photo oracle. */
export async function comparePoetryTextRegions(preview, downloaded, photo) {
  const a = await inputBytes(preview), b = await inputBytes(downloaded)
  const metadata = await sharp(a, STRICT).metadata(), exported = await sharp(b, STRICT).metadata()
  // These edit cases intentionally use <=2048px source images: preview and original are 1:1.
  assert.deepEqual(sizeOf(metadata), sizeOf(exported), 'Use unscaled Poetry edit fixtures for text-pixel comparisons')
  const result = {}
  for (const [name, area] of Object.entries(poetryTextRegions(photo))) {
    const crop = (bytes) => sharp(bytes, STRICT).extract(area).png().toBuffer()
    const first = await crop(a), second = await crop(b)
    const raw = exported.format === 'png' ? await comparePngReadback(first, second) : null
    const comparison = await comparePreviewToExport(first, second, exported.format === 'png'
      ? { maxMeanError: 0.01, maxTileMeanError: 0.1, pixelThreshold: 2, maxBadPixelFraction: 0 } : {})
    result[name] = { ...comparison, raw }
  }
  return result
}

// I AM retains PNG alpha. Compare premultiplied RGB (the observable contribution),
// plus alpha independently; hidden RGB at alpha=0 has no defined visual meaning.
// JPEG composites that same RGBA result over black, not Poetry's #FCFCFA paper.
// sharp output info.premultiplied describes its resize pipeline, not the returned
// straight-alpha bytes. Never pass that flag back as raw-input premultiplication.
const iamRaw = ({ width, height, channels }) => ({ width, height, channels })
function iamMean(image, area, { backingAlpha = 0, opaque = false } = {}) {
  const sums = [0, 0, 0, 0]
  assert.ok(area.x >= 0 && area.y >= 0 && area.width > 0 && area.height > 0
    && area.x + area.width <= image.info.width && area.y + area.height <= image.info.height)
  for (let y = area.y; y < area.y + area.height; y++) for (let x = area.x; x < area.x + area.width; x++) {
    const offset = (y * image.info.width + x) * 4, alpha = image.data[offset + 3] / 255
    for (let channel = 0; channel < 3; channel++) sums[channel] += image.data[offset + channel] * alpha * (1 - backingAlpha)
    sums[3] += opaque ? 255 : 255 * (backingAlpha + alpha * (1 - backingAlpha))
  }
  return sums.map((value) => value / (area.width * area.height))
}
function iamSample(name, reference, actual, area) {
  return { ...sample(name, reference.slice(0, 3), actual.slice(0, 3), area),
    referenceAlpha: reference[3], actualAlpha: actual[3], alphaError: Math.abs(reference[3] - actual[3]) }
}
function assertIAmSamples(regions, limits, label) {
  const result = assertSamples(regions, limits, label)
  const alphaMaxError = Math.max(...regions.map((region) => region.alphaError))
  assert.ok(alphaMaxError <= 1.5, `${label}: alpha error ${alphaMaxError} > 1.5`)
  return { ...result, alphaMaxError }
}

async function verifyIAmOutline(reference, output, geometry, format, quality) {
  const { left, right, strokeWidth: border, backingAlpha } = geometry
  if (!right) return null
  // Reconstruct ONLY the band boundary from source pixels and observed rectangles,
  // independently of app renderer/layout/text. Pixel-area coverage models fractional
  // Canvas edges. MCU-aligned crops retain JPEG chroma phase; 32px padding isolates
  // the measured strips from crop edges. A no-outline model is a mandatory negative.
  const strips = [
    { name: 'top', x: right.x + right.width * 0.25, y: right.y - 2, width: right.width * 0.5, height: border + 4 },
    { name: 'bottom', x: right.x + right.width * 0.25, y: right.y + right.height - border - 2, width: right.width * 0.5, height: border + 4 },
    { name: 'left', x: right.x - 2, y: right.y + right.height * 0.25, width: border + 4, height: right.height * 0.5 },
    { name: 'right', x: right.x + right.width - border - 2, y: right.y + right.height * 0.25, width: border + 4, height: right.height * 0.5 },
  ].map((area) => ({ name: area.name, x: Math.floor(area.x), y: Math.floor(area.y),
    width: Math.ceil(area.x + area.width) - Math.floor(area.x), height: Math.ceil(area.y + area.height) - Math.floor(area.y) }))
  const inner = { x: right.x + border, y: right.y + border, width: right.width - 2 * border, height: right.height - 2 * border }
  const coverage = (rect, x, y) => Math.max(0, Math.min(x + 1, rect.x + rect.width) - Math.max(x, rect.x))
    * Math.max(0, Math.min(y + 1, rect.y + rect.height) - Math.max(y, rect.y))
  const over = (data, offset, color, alpha) => {
    const previous = data[offset + 3] / 255, next = alpha + previous * (1 - alpha)
    for (let channel = 0; channel < 3; channel++) data[offset + channel] = next ? Math.round((color[channel] * alpha + data[offset + channel] * previous * (1 - alpha)) / next) : 0
    data[offset + 3] = Math.round(next * 255)
  }
  // Reuse the existing per-format/quality budgets against an encoded reference;
  // do not expand a raw-yellow tolerance until compressed pixels happen to pass.
  const limits = pixelLimits(format, quality)
  const regions = [], controls = []
  for (const strip of strips) {
    const crop = { left: Math.max(0, Math.floor((strip.x - 32) / 16) * 16), top: Math.max(0, Math.floor((strip.y - 32) / 16) * 16) }
    crop.width = Math.min(reference.info.width, Math.ceil((strip.x + strip.width + 32) / 16) * 16) - crop.left
    crop.height = Math.min(reference.info.height, Math.ceil((strip.y + strip.height + 32) / 16) * 16) - crop.top
    const raw = await sharp(reference.data, { raw: iamRaw(reference.info) }).extract(crop).raw().toBuffer({ resolveWithObject: true })
    const model = async (drawOutline) => {
      const data = Buffer.from(raw.data)
      for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) {
        const gx = x + crop.left, gy = y + crop.top, offset = (y * crop.width + x) * 4
        over(data, offset, [255, 224, 0], coverage(left, gx, gy))
        if (drawOutline) over(data, offset, [255, 224, 0], Math.max(0, coverage(right, gx, gy) - coverage(inner, gx, gy)))
        if (backingAlpha) over(data, offset, [0, 0, 0], coverage(inner, gx, gy) * backingAlpha)
      }
      if (format === 'png') return { data, info: raw.info }
      const bytes = await sharp(data, { raw: iamRaw(raw.info) }).flatten({ background: '#000000' })
        .jpeg({ quality, chromaSubsampling: output.metadata.chromaSubsampling ?? '4:2:0' }).toBuffer()
      return decode(bytes)
    }
    const positive = await model(true), negative = await model(false)
    const local = { ...strip, x: strip.x - crop.left, y: strip.y - crop.top }
    const actual = iamMean(output, strip), expected = iamMean(positive, local), absent = iamMean(negative, local)
    regions.push(iamSample(strip.name, expected, actual, strip))
    // Also check the normal-axis profile: moving a line within the strip must not
    // pass merely because its integrated yellow energy stays the same.
    const horizontal = strip.name === 'top' || strip.name === 'bottom'
    const profile = []
    for (let offset = 0; offset < (horizontal ? strip.height : strip.width); offset++) {
      const area = horizontal ? { ...strip, y: strip.y + offset, height: 1 } : { ...strip, x: strip.x + offset, width: 1 }
      const localArea = { ...area, x: area.x - crop.left, y: area.y - crop.top }
      profile.push({ expected: iamMean(positive, localArea), actual: iamMean(output, area), absent: iamMean(negative, localArea) })
    }
    const distance = (a, b) => a.slice(0, 3).reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / 3
    const profileDistance = (key) => profile.reduce((sum, row) => sum + distance(row.expected, row[key]), 0) / profile.length
    const contrast = profileDistance('absent'), modelError = profileDistance('actual')
    const absentError = profile.reduce((sum, row) => sum + distance(row.absent, row.actual), 0) / profile.length
    const control = { side: strip.name, crop, expected, actual, absent, contrast, modelError, absentError, profile }
    // Each edge must carry a visible boundary signal AND favor the yellow-border
    // model. Removing/shifting/recoloring the line cannot pass via JPEG tolerance.
    assert.ok(contrast >= 5 && modelError < contrast * 0.4 && absentError > contrast * 0.6,
      `I AM outline missing/misplaced or inconsistent with encoded yellow reference: ${JSON.stringify(control)}`)
    assert.ok(modelError <= limits.regionMean, `I AM outline boundary profile mismatch: ${JSON.stringify(control)}`)
    controls.push(control)
  }
  return { ...assertIAmSamples(regions, limits, 'I AM encoded outline reference'), controls,
    reference: 'source RGBA + independent area-coverage rectangles; same requested JPEG quality/subsampling; no-outline negative control' }
}

/**
 * Independent I AM oracle. Geometry comes from the test-only Canvas trace, never
 * application imports. The caller also asserts text/position/font/scale against
 * the controls. Do not reuse or relax Poetry's framed verifyExport above.
 */
export async function verifyIAmExport(source, downloaded, {
  scale = 100, format = 'jpeg', quality = 92, geometry, backing = false, backingOpacity = 50,
} = {}) {
  assert.ok([100, 75, 50, 25].includes(scale))
  assert.ok(Number.isInteger(quality) && quality >= 10 && quality <= 100)
  const expectedFormat = normalizedFormat(format)
  const sourceBytes = await inputBytes(source)
  const original = await decode(sourceBytes, { orient: true })
  const orientedSize = sizeOf(original.info)
  if (original.metadata.autoOrient) assert.deepEqual(orientedSize, original.metadata.autoOrient)
  for (const key of ['width', 'height']) {
    if (source?.[key] !== undefined) assert.equal(source[key], orientedSize[key])
  }
  const canvas = { width: Math.max(1, Math.round(orientedSize.width * scale / 100)),
    height: Math.max(1, Math.round(orientedSize.height * scale / 100)) }
  const bytes = await inputBytes(downloaded)
  assertContainer(bytes, expectedFormat)
  const output = await decode(bytes)
  assert.equal(output.metadata.format, expectedFormat)
  assert.deepEqual(sizeOf(output.info), canvas, 'I AM must have no frame or crop: canvas equals the oriented photo')
  assert.equal(output.metadata.orientation, undefined)
  for (const key of ['exif', 'xmp', 'iptc']) assert.ok(!output.metadata[key]?.length, `I AM export retained ${key}`)
  if (expectedFormat === 'jpeg' || !original.metadata.hasAlpha) assertOpaque(output, 'I AM opaque export')
  assert.ok(geometry?.left && Array.isArray(geometry.text), 'Observed I AM geometry is mandatory')
  assert.deepEqual(geometry.canvas, [canvas.width, canvas.height])
  const { left, right, strokeWidth, backingAlpha, text } = geometry
  assert.equal(typeof backing, 'boolean')
  assert.ok(Number.isInteger(backingOpacity) && backingOpacity >= 0 && backingOpacity <= 100)
  const expectedBackingAlpha = backing && right ? backingOpacity / 100 : 0
  assert.ok(Math.abs(backingAlpha - expectedBackingAlpha) <= 1 / 255, 'Observed backing must match the UI (default 50%, never 18%)')
  const union = { x: left.x, y: left.y, width: left.width + (right?.width ?? 0), height: left.height }
  assert.ok(union.width <= canvas.width * 0.86 + 1, 'I AM exceeds 86% photo width')
  assert.ok(Math.abs(union.x + union.width / 2 - canvas.width / 2) <= 1)
  assert.ok(union.x >= 0 && union.y >= 0 && union.x + union.width <= canvas.width && union.y + union.height <= canvas.height)
  if (right) {
    assert.ok(Math.abs(left.x + left.width - right.x) <= 1)
    assert.ok(Math.abs(left.y - right.y) <= 1 && Math.abs(left.height - right.height) <= 1)
    assert.ok(strokeWidth >= 2 - 1e-8 && backingAlpha >= 0 && backingAlpha <= 1)
  } else assert.equal(text.length, 1, 'Empty statement must not draw a right block')
  let reference = original
  if (canvas.width !== orientedSize.width || canvas.height !== orientedSize.height) {
    reference = await sharp(original.data, { raw: iamRaw(original.info) })
      .resize(canvas.width, canvas.height, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
      .raw().toBuffer({ resolveWithObject: true })
  }
  const overlaps = (a, b, padding = 0) => a.x < b.x + b.width + padding && a.x + a.width > b.x - padding
    && a.y < b.y + b.height + padding && a.y + a.height > b.y - padding
  const edge = Math.max(1, Math.min(64, Math.round(Math.min(canvas.width, canvas.height) * 0.04)))
  const regions = []
  const photoSample = (name, area) => iamSample(name, iamMean(reference, area, { opaque: expectedFormat === 'jpeg' }), iamMean(output, area), area)
  for (const v of GRID) for (const u of GRID) {
    const area = rectangle(canvas.width, canvas.height, u, v, edge)
    if (!overlaps(area, union, 16)) regions.push(photoSample(`photo-${u}-${v}`, area))
  }
  assert.ok(regions.length >= 15, 'Do not mask most of the photo to pass watermark checks')
  // Exact outer edges catch a border even when overall dimensions happen to match.
  for (const v of [0, 0.5, 1]) for (const u of [0, 1]) {
    const patch = rectangle(canvas.width, canvas.height, u, v, edge)
    const area = { ...patch, x: u === 0 ? 0 : canvas.width - 4, width: 4 }
    regions.push(photoSample(`edge-${u}-${v}`, area))
  }
  for (const v of [0, 1]) {
    const patch = rectangle(canvas.width, canvas.height, 0.5, v, edge)
    const area = { ...patch, y: v === 0 ? 0 : canvas.height - 4, height: 4 }
    regions.push(photoSample(`edge-center-${v}`, area))
  }
  const pixels = assertIAmSamples(regions, pixelLimits(expectedFormat, quality), 'I AM full-bleed RGBA photo/direction')
  const alpha = { sourceHasAlpha: original.metadata.hasAlpha, mode: expectedFormat === 'png' ? 'preserve' : 'black-composite',
    transparent: regions.filter((region) => region.referenceAlpha < 1).length,
    translucent: regions.filter((region) => region.referenceAlpha > 1 && region.referenceAlpha < 254).length,
    opaque: regions.filter((region) => region.referenceAlpha >= 254).length }
  if (source?.category === 'alpha' && expectedFormat === 'png') {
    assert.ok(alpha.transparent > 0 && alpha.translucent > 0 && alpha.opaque > 0, 'Exercise alpha=0, partial alpha and alpha=255 in actual PNG pixels')
  }
  const interior = []
  if (right) {
    const inset = Math.ceil(strokeWidth + 2)
    const height = Math.max(1, Math.min(32, Math.floor((right.height - inset * 2) / 8)))
    const width = Math.max(1, Math.min(64, Math.floor((right.width - inset * 2) / 8)))
    for (const v of [0, 0.15, 0.5, 0.85, 1]) for (const u of [0, 0.05, 0.25, 0.5, 0.75, 0.95, 1]) {
      const area = { x: Math.round(right.x + inset + u * (right.width - inset * 2 - width)),
        y: Math.round(right.y + inset + v * (right.height - inset * 2 - height)), width, height }
      if (text.some((line) => overlaps(area, line.bounds, expectedFormat === 'png' ? 1 : 3))) continue
      interior.push({ ...iamSample(`right-interior-${u}-${v}`, iamMean(reference, area, { backingAlpha: expectedBackingAlpha, opaque: expectedFormat === 'jpeg' }), iamMean(output, area), area),
        sourceAlpha: iamMean(reference, area)[3] })
    }
    assert.ok(interior.length >= 2, 'Need unobstructed right-block interior pixels')
  }
  const transparentOrBacking = interior.length
    ? assertIAmSamples(interior, pixelLimits(expectedFormat, quality), 'I AM right interior RGBA transparency/backing') : null
  // Measure actual decoded pixels over fully transparent source patches, not just
  // Canvas fillStyle/trace or an average diluted by opaque source pixels.
  const transparentSource = { expectedAlpha: expectedFormat === 'png' ? Math.round(expectedBackingAlpha * 255) : 255,
    pixels: 0, minAlpha: null, maxAlpha: null, blackPixels: 0, blackNoisePixels: 0, maxBlackChannel: 0,
    limits: { maxAlphaError: 0, maxBlackChannel: READBACK_NOISE.maxChannelError } }
  for (const region of interior.filter((entry) => entry.sourceAlpha === 0)) {
    const { x, y, width, height } = region.rect
    for (let py = y; py < y + height; py++) for (let px = x; px < x + width; px++) {
      const offset = (py * output.info.width + px) * 4, actual = output.data[offset + 3]
      assert.equal(actual, transparentSource.expectedAlpha, `Incorrect real alpha at ${px},${py}: ${actual}`)
      if (expectedFormat === 'png' && actual > 0) {
        const black = Math.max(output.data[offset], output.data[offset + 1], output.data[offset + 2])
        assert.ok(black <= READBACK_NOISE.maxChannelError, `Backing over transparent source must be black within 2 readback levels: ${black}`)
        transparentSource.blackPixels++
        transparentSource.blackNoisePixels += Number(black > 0)
        transparentSource.maxBlackChannel = Math.max(transparentSource.maxBlackChannel, black)
      }
      transparentSource.pixels++
      transparentSource.minAlpha = Math.min(transparentSource.minAlpha ?? actual, actual)
      transparentSource.maxAlpha = Math.max(transparentSource.maxAlpha ?? actual, actual)
    }
  }
  transparentSource.blackNoiseFraction = transparentSource.blackPixels ? transparentSource.blackNoisePixels / transparentSource.blackPixels : 0
  const countColor = (area, color, tolerance) => {
    let matched = 0, total = 0
    // Include pixels whose centers lie inside the region, including a 2px outline.
    for (let y = Math.max(0, Math.ceil(area.y - 0.5)); y < Math.min(canvas.height, Math.ceil(area.y + area.height - 0.5)); y++) {
      for (let x = Math.max(0, Math.ceil(area.x - 0.5)); x < Math.min(canvas.width, Math.ceil(area.x + area.width - 0.5)); x++) {
        const offset = (y * canvas.width + x) * output.info.channels
        if (output.data[offset + 3] >= 254 && color.every((value, channel) => Math.abs(output.data[offset + channel] - value) <= tolerance)) matched++
        total++
      }
    }
    return { matched, total, fraction: total ? matched / total : 0 }
  }
  const tolerance = expectedFormat === 'png' ? 5 : quality >= 85 ? 35 : 75
  const yellow = countColor(left, [255, 224, 0], tolerance)
  assert.ok(yellow.fraction >= 0.45, 'I AM left block must be a solid yellow fill')
  const ink = text.map((line, index) => countColor(line.bounds, index === 0 ? [0, 0, 0] : [255, 255, 255], tolerance))
  assert.ok(ink.every((value) => value.matched > 0 && value.fraction >= 0.025), 'Missing black prefix or white statement pixels')
  const outline = await verifyIAmOutline(reference, output, geometry, expectedFormat, quality)
  return { size: bytes.length, hash: hash(bytes), hashAlgorithm: 'sha256', format: expectedFormat, scale, qualityRequested: quality,
    source: { size: sourceBytes.length, hash: hash(sourceBytes), metadata: metadataSummary(original.metadata) },
    orientedSize, canvas, photo: { x: 0, y: 0, ...canvas }, metadata: metadataSummary(output.metadata),
    pixels, alpha, transparentOrBacking, transparentSource, watermark: { geometry, yellow, ink, outline } }
}

/** I AM-only adapter. Preserve Poetry's oracle/thresholds; compare RGB over black
 * and PNG alpha separately so transparency loss cannot hide in RGB averaging. */
export async function compareIAmPreviewToExport(preview, downloaded) {
  const firstBytes = await inputBytes(preview), secondBytes = await inputBytes(downloaded)
  const first = await decode(firstBytes), second = await decode(secondBytes)
  assert.ok(['jpeg', 'png'].includes(second.metadata.format))
  if (second.metadata.format === 'jpeg') assertOpaque(second, 'I AM JPEG')
  const black = (image) => sharp(image.data, { raw: iamRaw(image.info) }).flatten({ background: '#000000' }).png().toBuffer()
  const color = await comparePreviewToExport(await black(first), await black(second))
  let alpha = null
  if (second.metadata.format === 'png') {
    const channel = (image) => sharp(image.data, { raw: iamRaw(image.info) }).extractChannel(3).toColourspace('srgb').png().toBuffer()
    alpha = await comparePreviewToExport(await channel(first), await channel(second), {
      maxMeanError: 2, maxTileMeanError: 4, pixelThreshold: 8, maxBadPixelFraction: 0.02,
    })
  }
  return { preview: { hash: hash(firstBytes), ...sizeOf(first.info) }, exported: { hash: hash(secondBytes), ...sizeOf(second.info) },
    mode: second.metadata.format === 'png' ? 'premultiplied-rgb-and-alpha' : 'jpeg-over-black', color, alpha }
}

/**
 * Optional whole-canvas comparison: pass a canvas-only preview capture, not a
 * screenshot containing editor chrome. Fully decode both, resize to the same
 * non-upscaled raster, blur 0.8 px to tolerate rasterizer/JPEG noise, then assert
 * pixel errors AND 8x8 tile means. Does not replace verifyExport's privacy checks.
 */
export async function comparePreviewToExport(preview, downloaded, {
  maxEdge = 768, maxMeanError = 8, maxTileMeanError = 18,
  pixelThreshold = 32, maxBadPixelFraction = 0.1,
} = {}) {
  assert.ok(Number.isInteger(maxEdge) && maxEdge >= 64 && maxEdge <= 2048, 'maxEdge must be an integer in [64, 2048]')
  for (const value of [maxMeanError, maxTileMeanError, pixelThreshold]) {
    assert.ok(Number.isFinite(value) && value >= 0 && value <= 255, 'Pixel tolerances must be finite in [0, 255]')
  }
  assert.ok(Number.isFinite(maxBadPixelFraction) && maxBadPixelFraction >= 0 && maxBadPixelFraction <= 1)
  const firstBytes = await inputBytes(preview)
  const secondBytes = await inputBytes(downloaded)
  const first = await decode(firstBytes)
  const second = await decode(secondBytes)
  assertOpaque(first, 'Preview')
  assertOpaque(second, 'Export')
  const aspectError = Math.abs((first.info.width / first.info.height) / (second.info.width / second.info.height) - 1)
  const aspectTolerance = 2 / Math.min(first.info.width, first.info.height, second.info.width, second.info.height)
  assert.ok(aspectError <= aspectTolerance, `Preview/export aspect ratio mismatch: ${aspectError} > ${aspectTolerance}`)
  const factor = Math.min(1, maxEdge / Math.max(second.info.width, second.info.height),
    first.info.width / second.info.width, first.info.height / second.info.height)
  const commonSize = {
    width: Math.max(1, Math.round(second.info.width * factor)),
    height: Math.max(1, Math.round(second.info.height * factor)),
  }
  assert.ok(Math.min(commonSize.width, commonSize.height) >= 8, 'Images are too small for structural comparison')
  const reduce = (image) => sharp(image.data, { raw: image.info })
    .resize(commonSize.width, commonSize.height, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
    .removeAlpha().blur(0.8).raw().toBuffer({ resolveWithObject: true })
  const a = await reduce(first)
  const b = await reduce(second)
  let total = 0
  let squared = 0
  let maximum = 0
  let badPixels = 0
  for (let offset = 0; offset < a.data.length; offset += 3) {
    let pixelMax = 0
    for (let channel = 0; channel < 3; channel += 1) {
      const error = Math.abs(a.data[offset + channel] - b.data[offset + channel])
      total += error
      squared += error * error
      maximum = Math.max(maximum, error)
      pixelMax = Math.max(pixelMax, error)
    }
    if (pixelMax > pixelThreshold) badPixels += 1
  }
  const tiles = []
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      const x = Math.floor(column * commonSize.width / 8)
      const y = Math.floor(row * commonSize.height / 8)
      const area = {
        x, y, width: Math.floor((column + 1) * commonSize.width / 8) - x,
        height: Math.floor((row + 1) * commonSize.height / 8) - y,
      }
      tiles.push(sample(`tile-${row}-${column}`, mean(a, area), mean(b, area), area))
    }
  }
  const errors = {
    mean: total / a.data.length, rmse: Math.sqrt(squared / a.data.length), maxChannel: maximum,
    badPixelFraction: badPixels / (commonSize.width * commonSize.height),
    maxTileMean: Math.max(...tiles.map((tile) => tile.meanError)),
  }
  const limits = { maxMeanError, maxTileMeanError, pixelThreshold, maxBadPixelFraction }
  assert.ok(errors.mean <= maxMeanError && errors.maxTileMean <= maxTileMeanError && errors.badPixelFraction <= maxBadPixelFraction,
    `Preview/export structure mismatch: ${JSON.stringify({ errors, limits })}`)
  return {
    preview: { ...sizeOf(first.info), size: firstBytes.length, hash: hash(firstBytes) },
    exported: { ...sizeOf(second.info), size: secondBytes.length, hash: hash(secondBytes) },
    commonSize, aspectError, aspectTolerance, errors, limits, tiles,
  }
}
