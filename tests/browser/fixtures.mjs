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
