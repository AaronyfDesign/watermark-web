import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile, readdir, copyFile, rm, stat, rename } from 'node:fs/promises'
import { tmpdir, homedir, platform, arch, cpus, totalmem } from 'node:os'
import { resolve, join, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createFixtures, verifyCoverAsset, verifyExport, verifyPoetryTextEdit, comparePoetryTextRegions, comparePngReadback, captureDownload, compareIAmBackingReadbacks, verifyIAmExport, comparePreviewToExport, compareIAmPreviewToExport } from './fixtures.mjs'
import { installProbe } from './probe.mjs'
import { collectUiMicrocopyViolations, uiMicrocopyRules } from '../assertions/ui-microcopy.ts'

// No browser launch, CDP attachment, OS screenshot, activation or security changes.
// This suite talks ONLY to the existing CatDesk integrated tab through its CLI.
const exec = promisify(execFile)
const base = (process.env.ACCEPTANCE_URL ?? 'http://127.0.0.1:5173').replace(/\/+$/u, '')
const galleryPath = new URL(`${base}/`).pathname
const editorLink = `a[href="${galleryPath}editor/poetry-of-nature"]`
const iamLink = `a[href="${galleryPath}editor/i-am-slogan"]`
const IAM = { statement: '#editor-text-statement', position: '#editor-select-position', scale: '#editor-range-watermarkScale',
  backing: '#editor-toggle-backing', backingOpacity: '#editor-range-backingOpacity' }
const INITIAL_STATEMENTS = ['SLOGAN', 'DEFAULT', 'whatever it takes']
const QUALITY = '.export-settings input[type=range]'
const EXIF_KEYS = ['photographedAt', 'equipment', 'focalLength', 'aperture', 'shutterSpeed', 'iso']
const EDITED_EXIF = { photographedAt: '2025.01.23 04:56:07', equipment: 'EDITED CAMERA Z9',
  focalLength: '85mm', aperture: 'f/5.6', shutterSpeed: '1/800', iso: 'ISO1600' }
const run = process.env.ACCEPTANCE_RUN ?? 'development'
assert.match(run, /^[a-z0-9-]+$/u)
const phase = process.env.ACCEPTANCE_PHASE ?? 'P08'
assert.match(phase, /^P\d{2}$/u)
const evidence = resolve(`coordination/${phase.toLowerCase()}-evidence`, run)
const downloads = process.env.ACCEPTANCE_DOWNLOADS ?? join(homedir(), 'Downloads')
const report = { phase, base, run, started: new Date().toISOString(), checks: [], commands: [], samples: [], cycles: [], imports: [], health: [], screenshots: [], uiChecks: [] }
report.iAm = { imports: [], edits: [], samples: [], frames: [], cycles: [], networks: [] }
let visualEnvironment = null
let iamWorkerBaseline = 0
let iamLastPreview = null
let disconnected = null
let lastState = null
let activeCheck = 'setup'
const probeOffsets = {}
let fixtureRoot
let artifacts
let fixtures
let sequence = 0
async function save() { await writeFile(join(evidence, 'report.json'), JSON.stringify(report, null, 2) + '\n') }
async function action(command, outputPath) {
  if (disconnected) throw new Error(`Browser operations stopped after connection/session failure: ${disconnected.error}`)
  const started = Date.now()
  let stdout
  try {
    const options = { maxBuffer: 32 * 1024 ** 2, timeout: 90_000 }
    if (outputPath) {
      // CatDesk embeds a PNG in screenshot JSON and exits immediately after
      // stdout.write. A regular file descriptor keeps that large write complete;
      // a pipe can be truncated on exit. Still use the same CLI and integrated tab.
      await exec('/bin/sh', ['-c', 'exec catdesk browser-action "$1" > "$2"', 'catdesk-screenshot', JSON.stringify(command), outputPath], options)
      stdout = await readFile(outputPath, 'utf8')
    } else {
      ;({ stdout } = await exec('catdesk', ['browser-action', JSON.stringify(command)], options))
    }
  } catch (error) {
    report.commands.push({ action: command.action, exit: error.code, error: error.stderr || error.message, signal: error.signal, stdout: error.stdout })
    await connectionFailure(`${error.stderr || error.message} ${error.signal ?? ''} ${error.code ?? ''}`, command.action)
    await save()
    throw error
  }
  let response
  try { response = JSON.parse(stdout) }
  catch (error) { report.commands.push({ action: command.action, exit: 0, protocolError: error.message, bytes: stdout.length }); await save(); throw error }
  if (!response.success) {
    report.commands.push({ action: command.action, exit: 0, response })
    await connectionFailure(JSON.stringify(response), command.action)
    await save()
  }
  assert.equal(response.success, true, JSON.stringify(response))
  report.commands.push({ action: command.action, exit: 0, elapsed: Date.now() - started, lifecycle: response.data?.lifecycle })
  return response.data
}
async function evaluate(script) { return (await action({ action: 'evaluate', script })).result }
async function wait(expression) { await action({ action: 'waitforfunction', expression, timeout: 30_000 }) }
async function noUiHints(label) {
  const violations = await evaluate(`(${collectUiMicrocopyViolations.toString()})(document, ${JSON.stringify(uiMicrocopyRules)})`)
  report.uiChecks.push({ label, at: new Date().toISOString(), violations })
  await save()
  assert.deepEqual(violations, [], `P08 UI microcopy regression: ${label}`)
}
async function paletteMessage() {
  return evaluate('document.querySelector(`.palette-settings [role=status]`)?.textContent ?? null')
}
// Observe the same StyleCover DOM in both contexts; no application imports.
function readCovers(selector) {
  const rectangle = (element) => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x, y, width, height }
  }
  return [...document.querySelectorAll(selector)].map((root) => {
    const img = root.querySelector('img'), cover = img.closest('figure'), frame = img.parentElement
    const css = getComputedStyle(img)
    return { title: root.querySelector('h2')?.textContent ?? document.querySelector('h1')?.textContent,
      src: img.currentSrc, alt: img.alt, width: img.naturalWidth, height: img.naturalHeight,
      declared: [img.getAttribute('width'), img.getAttribute('height')], fit: css.objectFit,
      maxInlineSize: css.maxInlineSize, maxBlockSize: css.maxBlockSize,
      sharedCover: cover.classList.contains('style-cover'), sharedFrame: frame.classList.contains('style-cover-frame'),
      aspectRatio: getComputedStyle(cover).aspectRatio, box: rectangle(img), frame: rectangle(cover),
      imageFrame: rectangle(frame), card: rectangle(root), viewport: innerWidth }
  })
}
function assertCover(image) {
  assert.equal(image.sharedCover, true, 'Use the shared .style-cover in gallery and editor')
  assert.equal(image.sharedFrame, true)
  assert.equal(image.aspectRatio, '1 / 1')
  closeTo(image.frame.width, image.frame.height, 1, 'Square cover')
  assert.ok(image.width > 0 && image.height > 0, `Unloaded cover: ${image.title}`)
  assert.deepEqual(image.declared, [String(image.width), String(image.height)], 'Declared dimensions must match natural dimensions')
  assert.equal(image.fit, 'contain', `Cropped cover: ${image.title}`)
  assert.equal(image.maxInlineSize, '100%')
  assert.equal(image.maxBlockSize, '100%')
  assert.ok(image.box.width > 0 && image.box.height > 0)
  assert.ok(Math.abs(image.box.width / image.box.height - image.width / image.height) < 0.002, `Distorted cover: ${image.title}`)
  for (const frame of [image.frame, image.imageFrame]) {
    assert.ok(image.box.x >= frame.x && image.box.y >= frame.y - 3, 'Cover must remain inside its frame (including hover translation)')
    assert.ok(image.box.x + image.box.width <= frame.x + frame.width + 1)
    assert.ok(image.box.y + image.box.height <= frame.y + frame.height + 1)
  }
  assert.ok(image.frame.x >= 0 && image.frame.x + image.frame.width <= image.viewport + 1)
  assert.match(image.src, /\/cover(?:-[\w-]+)?\.webp$/u)
  assert.ok(image.alt.trim().length > 12, 'Cover needs a descriptive alt, not only a style name')
  const isIam = image.title === 'I AM SLOGAN'
  assert.deepEqual([image.width, image.height], isIam ? [2300, 1534] : [1447, 2570])
  if (isIam) {
    assert.match(image.alt, /雪山/u)
    assert.match(image.alt, /I AM THE ONLY WITNESS/u)
    assert.match(image.alt, /©\uFE0F?Aaronyf/u)
  }
}
async function verifyGalleryCover(label) {
  await wait('document.querySelectorAll(`.style-sample`).length === 2 && Array.from(document.querySelectorAll(`.style-sample`)).every(img => img.complete && img.naturalWidth > 0)')
  const cards = await evaluate(`(${readCovers.toString()})('.style-card')`)
  assert.equal(cards.length, 2)
  assert.deepEqual(cards.map((card) => card.title).sort(), ['I AM SLOGAN', 'POETRY OF NATURE'])
  cards.forEach(assertCover)
  const layout = await evaluate(`(()=>{const css=getComputedStyle(document.querySelector('.style-grid'));return {columns:css.gridTemplateColumns.split(' ').length,columnGap:parseFloat(css.columnGap),rowGap:parseFloat(css.rowGap),width:innerWidth,scrollWidth:document.documentElement.scrollWidth}})()`)
  assert.ok(layout.scrollWidth <= layout.width)
  for (const key of ['width', 'height']) {
    closeTo(cards[0].frame[key], cards[1].frame[key], 1, `Equal cover ${key}`)
    closeTo(cards[0].card[key], cards[1].card[key], 1, `Equal card ${key}`)
  }
  if (layout.width > 720) {
    assert.equal(layout.columns, 2, 'Desktop gallery must have two columns')
    closeTo(cards[0].frame.y, cards[1].frame.y, 1, 'Cover row alignment')
    closeTo(cards[1].card.x - cards[0].card.x - cards[0].card.width, layout.columnGap, 1, 'Equal desktop grid gap')
  } else {
    assert.equal(layout.columns, 1, '390px gallery must have one column')
    closeTo(cards[0].frame.x, cards[1].frame.x, 1, 'Cover column alignment')
    closeTo(cards[1].card.y - cards[0].card.y - cards[0].card.height, layout.rowGap, 1, 'Equal narrow grid gap')
  }
  const delivered = {}
  for (const card of cards) {
    const id = card.title === 'I AM SLOGAN' ? 'i-am-slogan' : 'poetry-of-nature'
    const response = await evaluate(`(async()=>{const r=await fetch(${JSON.stringify(card.src)});const b=await r.arrayBuffer();return {status:r.status,type:r.headers.get('content-type'),bytes:b.byteLength,sha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),v=>v.toString(16).padStart(2,'0')).join('')}})()`)
    assert.equal(response.status, 200)
    assert.match(response.type, /^image\/webp/u)
    const approved = await verifyCoverAsset(new URL(`../../src/styles/${id}/cover.webp`, import.meta.url), {
      width: card.width, height: card.height, size: id === 'i-am-slogan' ? 192230 : undefined,
    })
    assert.equal(response.bytes, approved.size)
    assert.equal(response.sha256, approved.hash)
    delivered[id] = { ...response, approved }
  }
  report.coverChecks ??= []
  report.coverChecks.push({ label, cards, layout, delivered })
  await save()
}
async function verifyEditorCover() {
  await wait('!!document.querySelector(`.summary-preview img`)?.complete && document.querySelector(`.summary-preview img`)?.naturalWidth > 0')
  const images = await evaluate(`(${readCovers.toString()})('.summary-preview')`)
  assert.equal(images.length, 1)
  const image = images[0]
  assertCover(image)
  const gallery = report.coverChecks?.flatMap((check) => check.cards).find((card) => card.title === image.title)
  assert.ok(gallery, 'Verify the delivered gallery asset before editor reuse')
  for (const key of ['src', 'alt', 'width', 'height', 'fit', 'aspectRatio']) assert.equal(image[key], gallery[key], `Shared cover ${key}`)
  report.editorCoverChecks ??= []
  for (const other of report.editorCoverChecks.filter((entry) => entry.viewport === image.viewport && entry.title !== image.title)) {
    closeTo(image.frame.width, other.frame.width, 1, 'Editor styles reuse equal-sized cover boxes')
    closeTo(image.frame.height, other.frame.height, 1, 'Editor styles reuse equal-sized cover boxes')
  }
  report.editorCoverChecks.push(image)
  await save()
}
async function snapshot(name, capture = false) {
  const state = await action({ action: 'snapshot', interactive: true })
  await writeFile(join(evidence, `${name}.json`), JSON.stringify(state, null, 2))
  await noUiHints(`snapshot: ${name}`)
  if (name.endsWith('editor-empty')) await verifyEditorCover()
  if (!capture) {
    if (name.endsWith('gallery')) await verifyGalleryCover(name)
    return
  }
  // CatDesk capture temporarily uses host bounds; repeating identical viewport
  // parameters can be cached. Trigger a real resize, restore the exact target,
  // then verify CSS geometry and the unmodified PNG (including full-page height).
  const viewport = name.startsWith('narrow-') ? { width: 390, height: 844 } : { width: 1440, height: 1000 }
  await action({ action: 'viewport', ...viewport, width: viewport.width + 1, deviceScaleFactor: 2 })
  await action({ action: 'viewport', ...viewport, deviceScaleFactor: 2 })
  const geometry = await evaluate(`({ width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scrollWidth:document.documentElement.scrollWidth,
    scrollHeight:Math.max(innerHeight,document.documentElement.scrollHeight,document.body.scrollHeight),
    regions:[...document.querySelectorAll('.style-card,.style-cover,.photo-workspace,.editor-summary,.editor-field,.button')].map(e=>{
      const r=e.getBoundingClientRect();return {className:e.className,x:r.x,y:r.y,width:r.width,height:r.height}
    }) })`)
  assert.equal(geometry.width, viewport.width)
  assert.equal(geometry.height, viewport.height)
  assert.equal(geometry.dpr, 2)
  assert.ok(geometry.scrollWidth <= viewport.width, `Horizontal overflow at ${name}`)
  for (const region of geometry.regions) {
    assert.ok(region.width > 0 && region.height > 0, `Empty layout region at ${name}: ${region.className}`)
    assert.ok(region.x >= 0 && region.x + region.width <= viewport.width + 1, `Clipped region at ${name}: ${region.className}`)
  }
  if (name.endsWith('gallery')) await verifyGalleryCover(name)
  if (name.endsWith('editor-empty')) await verifyEditorCover()
  // Capture the current CatDesk WEB page, not the OS desktop or only the canvas.
  // Keep the raw response so a changed CLI protocol cannot silently lose evidence.
  const target = join(evidence, `${name}.png`)
  const screenshot = await action({ action: 'screenshot', fullPage: true, path: target }, join(evidence, `${name}-screenshot.json`))
  const source = screenshot?.path ?? screenshot?.screenshotPath
  assert.equal(typeof source, 'string', 'CatDesk screenshot must return a local PNG path; inspect the saved response')
  assert.ok(source.length > 0, 'CatDesk screenshot path is empty')
  if (resolve(source) !== target) await copyFile(source, target)
  const png = await readFile(target)
  assert.ok(png.length > 24, 'Empty/truncated CatDesk screenshot')
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'CatDesk screenshot is not PNG')
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
  assert.equal(width, Math.round(viewport.width * geometry.dpr), `Wrong screenshot viewport at ${name}`)
  assert.ok(Math.abs(height - geometry.scrollHeight * geometry.dpr) <= geometry.dpr, `Incomplete full-page screenshot at ${name}: ${height} vs ${geometry.scrollHeight * geometry.dpr}`)
  report.screenshots.push({ name, path: target, source, fullPage: true, viewport, geometry, width, height, bytes: png.length, sha256: createHash('sha256').update(png).digest('hex') })
  await save()
  await noUiHints(`snapshot: ${name}`)
}
async function connectionFailure(error, actionName) {
  if (disconnected || !/CDP|connection closed|not running|ECONN|SIGTERM|SIGKILL/iu.test(error)) return
  disconnected = { error, action: actionName, check: activeCheck, at: new Date().toISOString(), lastState,
    classification: 'Transport/host failure; product, host crash and external session interference are not distinguished by this error alone. No restart or continuation.' }
  report.disconnection = disconnected
  await save() // Save the actual first error before any non-browser diagnostics.
  try { disconnected.previewHttp = (await fetch(base, { signal: AbortSignal.timeout(3000) })).status }
  catch (reason) { disconnected.previewHttpError = reason.message }
  try { disconnected.processes = (await exec('ps', ['-axo', 'pid,ppid,comm'])).stdout.split('\n').filter((line) => /CatDesk|CatPaw Desk|Electron|vite/iu.test(line)) }
  catch (reason) { disconnected.processError = reason.message }
}
async function current() {
  lastState = await evaluate('window.__p05.report()')
  await noUiHints(activeCheck)
  return lastState
}
async function health(label) {
  if (disconnected) throw new Error(`Not executed after transport/session failure: ${disconnected.error}`)
  const value = await evaluate('({url:location.href,visibility:document.visibilityState,ping:window.__p05?.ping?.()??null})')
  report.health.push({ label, at: new Date().toISOString(), ...value })
  if (report.environment) {
    const environment = visualEnvironment ?? report.environment
    if (!value.url.startsWith(base + '/') || value.ping?.runToken !== environment.runToken || value.ping?.timeOrigin !== environment.timeOrigin) {
      disconnected = { error: 'Integrated tab identity or probe changed externally', check: activeCheck, value, lastState, classification: 'Session identity lost; no product root cause established.' }
      report.disconnection = disconnected
      await save()
      throw new Error(disconnected.error)
    }
  }
  await save()
}
async function probeRecords(kind, startCursor = 0) {
  const records = []
  let cursor = startCursor
  for (;;) {
    const page = await evaluate(`window.__p05.read(${JSON.stringify(kind)}, {cursor:${cursor},limit:20})`)
    assert.equal(page.runToken, (visualEnvironment ?? report.environment).runToken)
    records.push(...page.records)
    if (!page.hasMore) return records
    cursor = page.nextCursor
  }
}
async function collectProbe(clear = false) {
  const kinds = ['imports', 'edits', 'spans', 'stages', 'longTasks', 'runtimeErrors']
  report.timings ??= Object.fromEntries(kinds.map((kind) => [kind, []]))
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const kind of kinds) {
      for (;;) {
        const page = await evaluate(`window.__p05.read(${JSON.stringify(kind)},{cursor:${probeOffsets[kind] ?? 0},limit:20})`)
        assert.equal(page.runToken, (visualEnvironment ?? report.environment).runToken)
        report.timings[kind].push(...page.records)
        probeOffsets[kind] = page.nextCursor
        await save() // Append each page once, even if a later drain is refused.
        if (!page.hasMore) break
      }
    }
    const totals = await evaluate('window.__p05.report().totals')
    if (!kinds.every((kind) => totals[kind] === probeOffsets[kind])) continue
    report.captureBoundary = { totals, offsets: { ...probeOffsets }, at: new Date().toISOString() }
    await save()
    if (clear) {
      const released = await evaluate(`window.__p05.drain(${JSON.stringify(totals)})`)
      for (const kind of kinds) probeOffsets[kind] = 0
      report.probeDrains ??= []
      report.probeDrains.push(released)
      await save()
    }
    return
  }
  assert.fail('Probe records did not settle at the saved end watermark; no records were discarded')
}
async function select(selector, value) { await action({ action: 'select', selector, values: [String(value)] }) }
async function click(selector) { await action({ action: 'click', selector }) }
async function resetOptions() {
  await evaluate('window.__p05.fallback(`native`)')
  if (!await evaluate('!!document.querySelector(`input[type=file]`)')) {
    await click(editorLink)
    await wait('!!document.querySelector(`input[type=file]`)')
  }
  if (!await evaluate('!!document.querySelector(`.export-settings`)')) return
  await wait('!document.querySelector(`.export-button`).disabled')
  await select('.export-settings label:nth-of-type(1) select', 100)
  await select('.export-settings label:nth-of-type(2) select', 'image/jpeg')
  await evaluate('document.querySelector(`input[type=range]`).focus()')
  await action({ action: 'press', key: 'End' })
  for (let i = 0; i < 8; i++) await action({ action: 'press', key: 'ArrowLeft' })
  await select('#palette-count', 5)
  await wait('document.querySelector(`#palette-status`).dataset.paletteStatus === `ready`')
}
async function exifDom(source, expectedContent = source.exifContent) {
  const controls = await evaluate(`Array.from(document.querySelectorAll('.editor-fields input'), e => ({
    id:e.id,value:e.value,readOnly:e.readOnly,disabled:e.disabled,type:e.type,
    label:document.getElementById(e.getAttribute('aria-labelledby'))?.textContent,
    describedBy:e.getAttribute('aria-describedby'),
    placeholder:e.placeholder,tabIndex:e.tabIndex
  }))`)
  assert.equal(controls.length, 7)
  assert.equal(controls[0].id, 'editor-text-title')
  assert.equal(controls[0].readOnly, false)
  assert.equal(controls[0].disabled, false)
  assert.equal(controls[0].placeholder, 'POETRY OF NATURE')
  assert.equal(controls[0].describedBy, null)
  for (const key of EXIF_KEYS) {
    const input = controls.find((control) => control.id === `editor-text-${key}`)
    assert.ok(input, `Missing EXIF field ${key}`)
    assert.equal(input.type, 'text')
    assert.equal(input.readOnly, false, `${key} must be editable`)
    assert.equal(input.disabled, false, `${key} must remain editable/accessible/copyable`)
    assert.ok(input.label && input.tabIndex >= 0)
    assert.equal(input.describedBy, null, `${key} must not retain an instructional description`)
    assert.equal(input.value, expectedContent[key], expectedContent === source.exifContent
      ? `${key} differs from the actual source EXIF` : `${key} differs from the explicitly edited value`)
    assert.equal(input.placeholder, '未记录')
  }
  return controls
}
async function canvasText(source, title, dimensions, expectedContent = source.exifContent) {
  const lines = await evaluate('window.__p05.lines')
  // The title is drawn as a whole; the tracked timestamp is drawn grapheme by
  // grapheme. Join the final frame, not text from earlier imports or edits.
  const index = lines.findLastIndex((line) => line.text === title.toUpperCase())
  assert.ok(index >= 0, 'Missing uppercase Canvas title')
  const frame = lines.slice(index)
  assert.ok(frame.every((line) => line.canvas.join('x') === dimensions), 'Text was not drawn at the expected canvas size')
  const content = expectedContent
  const expected = title.toUpperCase() + `PHOTOGRAPHED IN : ${content.photographedAt || 'YYYY.MM.DD HH:mm:ss'}`
    + content.equipment + ['focalLength', 'aperture', 'shutterSpeed', 'iso'].map((key) => content[key]).filter(Boolean).join('\u2002\u2002\u2002')
  assert.equal(frame.map((line) => line.text).join(''), expected, expectedContent === source.exifContent
    ? 'Canvas text differs from source EXIF' : 'Canvas text differs from edited EXIF content')
  assert.ok(frame.every(line => !/丁满|©/u.test(line.text)), 'Static cover credit leaked into a user preview/export')
  return frame
}
async function upload(source) {
  await evaluate('window.__p05.lines.length=0')
  const old = await evaluate('document.querySelector(`canvas`)?.dataset.renderSequence ?? null')
  await action({ action: 'upload', selector: 'input[type=file]', files: [source.path] })
  await wait(`document.querySelector('.photo-info')?.textContent.includes(${JSON.stringify(source.name)}) && document.querySelector('canvas')?.dataset.renderSequence !== ${JSON.stringify(old)} && document.querySelector('#palette-status')?.dataset.paletteStatus === 'ready' && document.querySelector('canvas')?.dataset.paletteColors === document.querySelector('#palette-status')?.dataset.paletteColors`)
  const state = await current()
  assert.deepEqual(state.errors, [])
  assert.match(state.info, new RegExp(`${source.width} × ${source.height}`))
  assert.equal(JSON.parse(state.palette.paletteColors).length, Number(state.palette.paletteCount))
  assert.equal(await paletteMessage(), `已提取 ${JSON.parse(state.palette.paletteColors).length} 个主色`)
  for (const key of ['paletteStatus', 'paletteColors', 'paletteCount', 'paletteJob', 'paletteMode', 'paletteMs', 'paletteTotalMs', 'paletteSample', 'paletteRetained']) {
    assert.ok(Object.hasOwn(state.palette, key), `Missing palette telemetry: ${key}`)
  }
  assert.equal(await evaluate('document.querySelector(`.editor-fields h2`)?.textContent'), '照片设置')
  assert.equal(await evaluate('document.querySelector(`.export-settings h2`)?.textContent'), '导出设置')
  const sample = state.palette.paletteSample.split('x').map(Number)
  assert.ok(Math.max(...sample) <= 320 && sample[0] * sample[1] <= 30_000)
  const controls = await exifDom(source)
  const dimensions = await evaluate('(()=>{const c=document.querySelector(`.photo-preview canvas`);return `${c.width}x${c.height}`})()')
  const text = await canvasText(source, controls[0].value, dimensions)
  report.imports.push({ name: source.name, state, rawExif: source.rawExif, controls, text })
  await save()
  return state
}
async function canvasFile(name) {
  // CatDesk caps a single CLI response at 64 KiB. Read the original PNG in
  // bounded chunks rather than shrinking the canvas or weakening pixel checks.
  const size = await evaluate('(()=>{window.__p05.capture=document.querySelector(`.photo-preview canvas`).toDataURL(`image/png`).split(`,`)[1];return window.__p05.capture.length})()')
  let encoded = ''
  try {
    for (let offset = 0; offset < size; offset += 48_000) encoded += await evaluate(`window.__p05.capture.slice(${offset},${offset + 48_000})`)
  } finally { await evaluate('delete window.__p05.capture') }
  assert.equal(encoded.length, size)
  const path = join(artifacts, `${name}.png`)
  await writeFile(path, Buffer.from(encoded, 'base64'))
  return path
}
async function download(source, options = {}, retain = false, expectedContent = source.exifContent) {
  await health(`download: ${source.name}`)
  const before = new Set(await readdir(downloads))
  const controls = await exifDom(source, expectedContent)
  await evaluate('window.__p05.lines.length=0;document.querySelector(`.export-button`).scrollIntoView({block:`center`})')
  await click('.export-button')
  await wait('!!document.querySelector(`.export-settings [role=alert]`) || (!!document.querySelector(`.export-receipt`) && !document.querySelector(`.export-button`).disabled)')
  const state = await current()
  assert.deepEqual(state.errors, [], 'Export reported a visible error')
  assert.ok(state.receipt.exportBytes)
  const expected = state.receipt.exportFilename
  assert.ok(expected, 'Missing structured export filename')
  const stem = expected.replace(/\.(jpg|png)$/u, '')
  let downloaded
  for (let attempt = 0; attempt < 80; attempt++) {
    const names = (await readdir(downloads)).filter((name) => !before.has(name) && name.startsWith(stem) && /\.(jpg|png)$/u.test(name))
    if (names.length === 1 && (await stat(join(downloads, names[0]))).size === Number(state.receipt.exportBytes)) {
      downloaded = join(downloads, names[0]); break
    }
    await delay(250)
  }
  if (!downloaded) await health(`missing download: ${expected}`)
  assert.ok(downloaded, `No completed real browser download for ${expected}`)
  const path = join(artifacts, `${++sequence}-${expected}`)
  await copyFile(downloaded, path)
  await rm(downloaded) // Only the new file created by this exact test action.
  const verified = await verifyExport(source, path, options)
  assert.equal(verified.size, Number(state.receipt.exportBytes))
  const text = await canvasText(source, controls[0].value, state.receipt.exportCanvas, expectedContent)
  const item = { name: source.name, options, receipt: state.receipt, verified, rawExif: source.rawExif, expectedContent: { ...expectedContent }, controls, text, path: retain ? path : null }
  report.samples.push(item)
  await save()
  if (retain && verified.size < 300_000) await copyFile(path, join(evidence, `${sequence}-${expected}`))
  return { path, state, verified }
}
async function editPoetryExif(source, label) {
  const expected = { ...source.exifContent }
  await exifDom(source)
  await select('.export-settings label:nth-of-type(1) select', 100)
  await select('.export-settings label:nth-of-type(2) select', 'image/png')
  let previousPreview = await canvasFile(`${label}-before`)
  let previousExport = await download(source, { format: 'png' })
  const edits = []
  for (const key of EXIF_KEYS) {
    const before = await current(), offset = await evaluate('window.__p05.timings.edits.length')
    await evaluate('window.__p05.lines.length=0')
    await action({ action: 'fill', selector: `#editor-text-${key}`, value: EDITED_EXIF[key] })
    await wait(`document.querySelector('.photo-preview canvas')?.dataset.renderSequence !== ${JSON.stringify(before.preview.renderSequence)}`)
    expected[key] = EDITED_EXIF[key]
    const controls = await exifDom(source, expected), after = await current()
    const dimensions = await evaluate('(()=>{const c=document.querySelector(`.photo-preview canvas`);return `${c.width}x${c.height}`})()')
    const text = await canvasText(source, controls[0].value, dimensions, expected)
    assert.deepEqual(after.counts, before.counts, 'EXIF edits must not decode images or create workers')
    assert.equal(after.palette.paletteJob, before.palette.paletteJob)
    const timings = await probeRecords('edits', offset)
    assert.ok(timings.length >= 1)
    assert.ok(timings.every((entry) => entry.elapsed <= 100 && entry.bitmapDelta === 0 && entry.workerDelta === 0
      && entry.paletteJobBefore === entry.paletteJobAfter), JSON.stringify(timings))
    const preview = await canvasFile(`${label}-${key}`)
    const previewPixels = await verifyPoetryTextEdit(previousPreview, preview, source, key)
    const exported = await download(source, { format: 'png' }, false, expected)
    const exportPixels = await verifyPoetryTextEdit(previousExport.path, exported.path, source, key)
    const comparison = await comparePreviewToExport(preview, exported.path)
    const textRegions = await comparePoetryTextRegions(preview, exported.path, source)
    edits.push({ key, value: expected[key], controls, text, timings, previewPixels, exportPixels, comparison, textRegions })
    await rm(previousPreview)
    await rm(previousExport.path)
    previousPreview = preview
    previousExport = exported
  }
  assert.equal(edits.length, 6)
  const previewPath = join(evidence, `${label}-preview.png`), pngPath = join(evidence, `${label}-export.png`)
  await copyFile(previousPreview, previewPath)
  await copyFile(previousExport.path, pngPath)
  await select('.export-settings label:nth-of-type(2) select', 'image/jpeg')
  const jpeg = await download(source, { format: 'jpeg' }, false, expected)
  const jpegComparison = await comparePreviewToExport(previousPreview, jpeg.path)
  const jpegTextRegions = await comparePoetryTextRegions(previousPreview, jpeg.path, source)
  const jpegPath = join(evidence, `${label}-export.jpg`)
  await copyFile(jpeg.path, jpegPath)
  report.poetryExifEdits ??= []
  report.poetryExifEdits.push({ label, name: source.name, rawExif: source.rawExif, sourceContent: source.exifContent,
    editedContent: { ...expected }, edits, previewPath, pngPath, jpegPath, jpegComparison, jpegTextRegions })
  await rm(previousPreview)
  await rm(previousExport.path)
  await rm(jpeg.path)
  await save()
  return expected
}
async function paletteCheck(count) {
  await health(`palette ${count} swatches`)
  await select('#palette-count', count)
  await wait(`document.querySelector('#palette-status')?.dataset.paletteStatus === 'ready' && document.querySelector('#palette-status')?.dataset.paletteCount === '${count}' && document.querySelector('canvas')?.dataset.paletteColors === document.querySelector('#palette-status')?.dataset.paletteColors`)
  const result = await evaluate(`(()=>{const c=document.querySelector('.photo-preview canvas');const ctx=c.getContext('2d');const p=JSON.parse(c.dataset.paletteColors);const info=document.querySelector('[data-decode-path] dd:last-child').parentElement.parentElement;const [w,h]=[...info.querySelectorAll('dd')].at(-1).textContent.split(' × ').map(Number);const x=Math.round(w*.03),y=Math.round(w*.185)+h+w*.051,width=w*(${count}===4?.333:.437);return {p,width,swatch:width/${count},samples:p.map((color,i)=>({color,actual:[...ctx.getImageData(Math.floor(x+(i+.5)*width/${count}),Math.floor(y+w*.017),1,1).data]}))};})()`)
  assert.equal(result.p.length, count)
  for (const sample of result.samples) {
    const rgb = sample.color.match(/[a-f\d]{2}/giu).map((v) => parseInt(v, 16))
    assert.ok(rgb.every((v, i) => Math.abs(v - sample.actual[i]) <= 2), JSON.stringify(result))
  }
  const strip = await evaluate(`(()=>{const previous=window.__p05.stage('test-palette-readback');try{const c=document.querySelector('.photo-preview canvas'),ctx=c.getContext('2d'),r=${JSON.stringify(result)};const [w,h]=document.querySelector('[data-decode-path] div:last-child dd').textContent.split(' × ').map(Number),x=Math.round(w*.03),y=Math.round(w*.185)+h+w*.051;const start=Math.ceil(x),end=Math.floor(x+r.width);let maxError=0,samples=0;for(const fraction of [.2,.5,.8]){const pixels=ctx.getImageData(start,Math.floor(y+w*.034*fraction),end-start,1).data;for(let px=start;px<end;px++){const pos=(px+.5-x)/r.swatch;if(Math.abs(pos-Math.round(pos))*r.swatch<1.1)continue;const rgb=r.p[Math.min(${count}-1,Math.floor(pos))].match(/[a-f\\d]{2}/gi).map(v=>parseInt(v,16));const offset=(px-start)*4;for(let k=0;k<3;k++)maxError=Math.max(maxError,Math.abs(pixels[offset+k]-rgb[k]));if(pixels[offset+3]!==255)throw new Error('Transparent palette gap');samples++}}return{maxError,samples,count:${count},width:r.width,swatch:r.swatch}}finally{window.__p05.stage(previous)}})()`)
  assert.ok(strip.samples > 100 && strip.maxError <= 2, JSON.stringify(strip))
  report.checks.push({ name: `equal-swatches-${count}`, result, strip })
  return result
}

// I AM uses the shared editor/export DOM but deliberately has no palette dependency.
async function iamDom(defaults = false) {
  const dom = await evaluate(`(() => {
    const controls = [...document.querySelectorAll('.editor-fields input,.editor-fields select,.editor-fields textarea')]
      .map(e => ({ id:e.id,type:e.type,value:e.value,checked:e.checked,readOnly:e.readOnly,disabled:e.disabled,
        min:e.min,max:e.max,step:e.step,maxLength:e.maxLength,role:e.getAttribute('role'),
        label:document.getElementById(e.getAttribute('aria-labelledby'))?.textContent,
        output:e.closest('label')?.querySelector('output')?.textContent,
        options:e.options ? [...e.options].map(o=>o.value) : null }));
    return { title:document.querySelector('h1')?.textContent,controls,
      loaded:!!document.querySelector('.photo-preview canvas'),
      forbidden:[...document.querySelectorAll('#palette-status,#palette-count,.palette-settings,input[id^="editor-text-"]')]
        .map(e=>e.id).filter(id=>id!=='editor-text-statement'),
      labels:[...document.querySelectorAll('label,dt')].map(e=>e.textContent),
      text:document.querySelector('main')?.textContent ?? document.body.textContent };
  })()`)
  assert.equal(dom.title, 'I AM SLOGAN')
  assert.deepEqual(dom.forbidden, [], 'I AM must not render palette or Poetry fields')
  assert.ok(!dom.labels.some((label) => /标题|拍摄时间|器材|焦距|光圈|快门|ISO|主色|GPS|纬度|经度|白框/iu.test(label)))
  assert.doesNotMatch(dom.text, /P07 SYNTHETIC|2026\.12\.02|50mm|f\/2\.8|1\/125|ISO200|主色|PHOTOGRAPHED IN/u)
  // The shared editor shows its thumbnail before upload, not editable fields.
  if (!dom.loaded && dom.controls.length === 0) return null
  assert.deepEqual(dom.controls.map((control) => `#${control.id}`).sort(), Object.values(IAM).sort(), 'Only the five declared I AM controls are present')
  const field = (selector) => dom.controls.find((control) => `#${control.id}` === selector)
  const statement = field(IAM.statement), position = field(IAM.position), scale = field(IAM.scale), backing = field(IAM.backing)
  const backingOpacity = field(IAM.backingOpacity)
  assert.equal(statement.type, 'text')
  assert.equal(statement.readOnly, false)
  assert.equal(statement.disabled, false)
  assert.ok(statement.maxLength >= 32 && statement.maxLength <= 1000, 'Statement needs a finite practical maxlength')
  assert.deepEqual(position.options, ['upper', 'center', 'lower'].map((value) => JSON.stringify(value)))
  assert.equal(scale.type, 'range')
  assert.equal(scale.min, '50')
  assert.equal(scale.max, '150')
  assert.equal(backing.type, 'checkbox')
  assert.equal(backing.role, 'switch')
  assert.equal(backingOpacity.type, 'range')
  assert.equal(backingOpacity.min, '0')
  assert.equal(backingOpacity.max, '100')
  assert.equal(backingOpacity.step, '1')
  assert.equal(backingOpacity.label, '底衬不透明度')
  assert.equal(backingOpacity.output, `${backingOpacity.value}%`)
  assert.equal(backingOpacity.disabled, !backing.checked, 'Opacity slider follows the backing switch')
  assert.ok(Number.isInteger(Number(backingOpacity.value)) && Number(backingOpacity.value) >= 0 && Number(backingOpacity.value) <= 100)
  if (defaults) {
    assert.ok([...INITIAL_STATEMENTS, 'WHATEVER IT TAKES'].includes(statement.value), `Invalid initial statement: ${statement.value}`)
    assert.equal(backingOpacity.value, '50')
    assert.equal(position.value, JSON.stringify('center'))
    assert.equal(scale.value, '100')
    assert.equal(backing.checked, false)
  }
  return { statement: statement.value, position: JSON.parse(position.value), watermarkScale: Number(scale.value),
    backing: backing.checked, backingOpacity: Number(backingOpacity.value), maxLength: statement.maxLength }
}
async function iamNetwork(label) {
  const network = await evaluate('window.__p05.networkReport()')
  report.iAm.networks.push({ label, ...network })
  await save()
  // Stronger than a provider denylist: no application API calls, even to a same-origin AI proxy.
  assert.deepEqual(network.requests, [], 'I AM must not call fetch/XHR/beacon/WebSocket/EventSource')
  for (const resource of network.resources) {
    const url = new URL(resource.url, base)
    if (['blob:', 'data:'].includes(url.protocol)) continue
    assert.equal(url.origin, new URL(base).origin, `External I AM resource: ${url}`)
    assert.ok(/\.(?:js|css|png|jpe?g|webp|svg|ico|woff2?)(?:$|\?)/iu.test(url.pathname + url.search)
      || (run === 'development' && /\/(?:src|node_modules|@vite|@id)\//u.test(url.pathname)), `Unexpected non-static request: ${url}`)
  }
}
async function resetIAmTrace() {
  await evaluate('window.__p05.lines.length=0;window.__p05.canvasTrace.operations.length=0;window.__p05.canvasTrace.overflow=false')
}
const closeTo = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} vs ${expected} (±${tolerance})`)
async function iamGeometry(content, dimensions, label) {
  const operations = []
  let cursor = 0
  for (;;) {
    const page = await evaluate(`window.__p05.readCanvas({cursor:${cursor},limit:20})`)
    assert.equal(page.runToken, (visualEnvironment ?? report.environment).runToken)
    assert.equal(page.overflow, false, 'Canvas trace overflow: never silently drop geometry evidence')
    operations.push(...page.operations)
    if (!page.hasMore) break
    cursor = page.nextCursor
  }
  assert.ok(!operations.some((operation) => operation.method === 'getImageData'
    && Math.max(...operation.canvas) <= 320 && operation.args[2] * operation.args[3] > 1), 'I AM must not sample pixels for main-thread palette extraction')
  const prefix = operations.findLast((operation) => operation.method === 'fillText' && operation.args[0] === 'I AM')
  assert.ok(prefix, 'Missing fixed I AM prefix in Canvas')
  assert.deepEqual(prefix.canvas, dimensions)
  const sameCanvas = operations.filter((operation) => operation.canvasId === prefix.canvasId)
  const imageIndex = sameCanvas.findLastIndex((operation) => operation.method === 'drawImage')
  assert.ok(imageIndex >= 0, 'I AM photo must be drawn before its watermark')
  const photo = sameCanvas[imageIndex]
  const frame = sameCanvas.slice(imageIndex + 1)
  const rect = (operation, args = operation.args) => {
    const [a, b, c, d, e, f] = operation.transform
    assert.ok(a > 0 && d > 0 && Math.abs(b) < 1e-8 && Math.abs(c) < 1e-8, 'Unexpected rotated/skewed I AM watermark')
    return { x: args[0] * a + e, y: args[1] * d + f, width: args[2] * a, height: args[3] * d }
  }
  const destination = photo.args.length === 2 ? [...photo.args, ...photo.source] : photo.args.slice(-4)
  const photoRect = rect(photo, destination)
  for (const [key, expected] of Object.entries({ x: 0, y: 0, width: dimensions[0], height: dimensions[1] })) closeTo(photoRect[key], expected, 1, `Full-bleed photo ${key}`)
  if (photo.args.length === 8) assert.deepEqual(photo.args.slice(0, 4), [0, 0, ...photo.source], 'Photo must not be cropped')
  const isYellow = (value) => value.toLowerCase() === '#ffe000' || /^rgb\(255,\s*224,\s*0\)$/u.test(value)
  const fills = frame.filter((operation) => operation.method === 'fillRect')
  const yellow = fills.filter((operation) => isYellow(operation.fill))
  assert.equal(yellow.length, 1, 'Exactly one solid yellow left block')
  const left = rect(yellow[0])
  const outlines = frame.filter((operation) => operation.method === 'strokeRect')
  const statement = content.statement.trim().replace(/\s+/gu, ' ').replace(/[a-z]/g, (letter) => letter.toUpperCase())
  assert.equal(outlines.length, statement ? 1 : 0, 'Empty statement must not leave a right outline')
  let right = null, strokeWidth = 0
  if (statement) {
    const outline = outlines[0]
    assert.ok(isYellow(outline.stroke))
    closeTo(outline.transform[0], outline.transform[3], 1e-8, 'Uniform watermark scale')
    strokeWidth = outline.lineWidth * outline.transform[0]
    assert.ok(strokeWidth >= 2 - 1e-8, 'Outline needs at least two output pixels')
    const expectedStroke = Math.max(2, left.height * 0.035)
    closeTo(strokeWidth, expectedStroke, expectedStroke * 0.1 + 0.5, 'Reference outline width')
    const path = rect(outline)
    right = { x: path.x - strokeWidth / 2, y: path.y - strokeWidth / 2, width: path.width + strokeWidth, height: path.height + strokeWidth }
    closeTo(left.x + left.width, right.x, 1, 'Touching blocks (no gap/overlap)')
    closeTo(left.y, right.y, 1, 'Aligned top')
    closeTo(left.height, right.height, 1, 'Equal block height')
  }
  const otherFills = fills.filter((operation) => operation !== yellow[0])
  const expectedBackingAlpha = content.backing && statement ? content.backingOpacity / 100 : 0
  assert.equal(otherFills.length, expectedBackingAlpha > 0 ? 1 : 0, 'Backing belongs only inside a nonempty right block with positive opacity')
  let backingAlpha = 0
  if (otherFills.length) {
    const backing = otherFills[0], area = rect(backing)
    const rgba = /^rgba?\(0,\s*0,\s*0(?:,\s*([\d.]+))?\)$/u.exec(backing.fill)
    assert.ok(backing.fill === '#000000' || rgba, 'Backing must be black')
    backingAlpha = backing.alpha * Number(rgba?.[1] ?? 1)
    assert.ok(backingAlpha > 0 && backingAlpha <= 1, 'Positive backing may be translucent or fully opaque')
    closeTo(area.x, right.x + strokeWidth, 1, 'Backing inset x')
    closeTo(area.y, right.y + strokeWidth, 1, 'Backing inset y')
    closeTo(area.width, right.width - 2 * strokeWidth, 1, 'Backing inner width')
    closeTo(area.height, right.height - 2 * strokeWidth, 1, 'Backing inner height')
  }
  // Canvas serializes rgba alpha to limited precision; default 50% is never the old 18%.
  closeTo(backingAlpha, expectedBackingAlpha, 1 / 255, 'Backing alpha follows the UI opacity and switch')
  const textOps = frame.filter((operation) => operation.method === 'fillText')
  assert.deepEqual(textOps.map((operation) => operation.args[0]), statement ? ['I AM', statement] : ['I AM'], 'Canvas must contain only the normalized I AM statement, no EXIF')
  const text = textOps.map((operation, index) => {
    assert.match(operation.font, /Helvetica Neue/u)
    assert.match(operation.font, /PingFang SC/u)
    assert.match(operation.font, /Arial/u)
    assert.doesNotMatch(operation.font, /Inter/iu)
    if (index === 0) assert.match(operation.font, /\b(?:bold|[6-9]00)\b/u)
    else assert.doesNotMatch(operation.font, /\b(?:bold|[5-9]00)\b/u)
    assert.equal(operation.fill.toLowerCase(), index === 0 ? '#000000' : '#ffffff')
    assert.equal(operation.alpha, 1)
    assert.equal(operation.composite, 'source-over')
    const [, x, y, maxWidth] = operation.args
    assert.equal(maxWidth, undefined, 'Use shared proportional geometry, not fillText maxWidth squeezing')
    const metrics = operation.metrics
    const bounds = rect(operation, [x - metrics.left, y - metrics.ascent, metrics.left + metrics.right, metrics.ascent + metrics.descent])
    const block = index === 0 ? left : right
    assert.ok(bounds.width > 0 && bounds.height > 0)
    assert.ok(bounds.x >= block.x - 1 && bounds.y >= block.y - 1 && bounds.x + bounds.width <= block.x + block.width + 1 && bounds.y + bounds.height <= block.y + block.height + 1, 'Single-line text must stay inside its block')
    return { value: operation.args[0], font: operation.font, bounds }
  })
  assert.equal(yellow[0].alpha, 1)
  if (outlines.length) assert.equal(outlines[0].alpha, 1)
  const width = left.width + (right?.width ?? 0)
  assert.ok(width <= dimensions[0] * 0.86 + 1, 'Watermark exceeds 86%')
  closeTo(left.x + width / 2, dimensions[0] / 2, 1, 'Horizontal centering')
  closeTo(left.y + left.height / 2, dimensions[1] * { upper: 0.33, center: 0.5, lower: 0.62 }[content.position], dimensions[1] * 0.01 + 1, 'Vertical position')
  const baseHeight = Math.min(dimensions[0] * 0.12, dimensions[1] * (dimensions[0] > dimensions[1] ? 0.105 : 0.125)) * content.watermarkScale / 100
  assert.ok(left.height <= baseHeight * 1.06 + 1, 'Watermark exceeds reference block height')
  if (statement.length <= 2) closeTo(left.height, baseHeight, baseHeight * 0.06 + 1, 'Unclamped watermark size')
  const geometry = { canvas: dimensions, left, right, strokeWidth, backingAlpha, text, width }
  report.iAm.frames.push({ label, content, geometry, operations })
  await save()
  return geometry
}
async function iamState() {
  const state = await current()
  assert.deepEqual(state.errors, [])
  assert.deepEqual(state.palette, {})
  assert.equal(state.workers, 0)
  assert.equal(state.counts.workerCreated, iamWorkerBaseline, 'I AM must never create a palette worker, even transiently')
  await iamDom()
  return state
}
async function iamPreviewGeometry(label) {
  const dimensions = await evaluate('(()=>{const c=document.querySelector(`.photo-preview canvas`);return [c.width,c.height]})()')
  assert.ok(Math.max(...dimensions) <= 2048, 'Editing must use only a small preview')
  iamLastPreview = await iamGeometry(await iamDom(), dimensions, label)
  return iamLastPreview
}
async function uploadIAm(source) {
  const previousContent = await iamDom()
  await resetIAmTrace()
  const old = await evaluate('document.querySelector(`.photo-preview canvas`)?.dataset.renderSequence ?? null')
  await action({ action: 'upload', selector: 'input[type=file]', files: [source.path] })
  await wait(`document.querySelector('.photo-info')?.textContent.includes(${JSON.stringify(source.name)}) && !!document.querySelector('.photo-preview canvas')?.dataset.renderSequence && document.querySelector('.photo-preview canvas').dataset.renderSequence !== ${JSON.stringify(old)} && document.querySelector('.export-button')?.disabled === false`)
  const state = await iamState()
  if (previousContent) assert.deepEqual(await iamDom(), previousContent, 'Replacing a photo must preserve the current statement and all I AM controls')
  assert.ok(state.info.includes(`${source.width} × ${source.height}`))
  const geometry = await iamPreviewGeometry(`import ${source.name}`)
  closeTo(geometry.canvas[0] / geometry.canvas[1], source.width / source.height, 2 / Math.min(...geometry.canvas), 'Preview photo aspect')
  report.iAm.imports.push({ name: source.name, state, geometry })
  return { state, geometry }
}
async function editIAm(selector, change) {
  const before = await iamState()
  const spanOffset = await evaluate('window.__p05.timings.spans.length')
  const editOffset = await evaluate('window.__p05.timings.edits.length')
  await resetIAmTrace()
  await change()
  await wait(`!!document.querySelector('.photo-preview canvas')?.dataset.renderSequence && document.querySelector('.photo-preview canvas').dataset.renderSequence !== ${JSON.stringify(before.preview.renderSequence)}`)
  const after = await iamState()
  assert.deepEqual(after.counts, before.counts, 'I AM edits must not decode, close/transfer images or start workers')
  const spans = await probeRecords('spans', spanOffset)
  assert.ok(!spans.some((span) => ['createImageBitmap', 'HTMLImageElement.load'].includes(span.kind)), 'Editing must not reload an HTML image either')
  const edits = await probeRecords('edits', editOffset)
  assert.ok(edits.length >= 1, `Missing edit timing for ${selector}`)
  assert.ok(edits.every((edit) => edit.elapsed <= 100 && edit.bitmapDelta === 0 && edit.workerDelta === 0), JSON.stringify(edits))
  const geometry = await iamPreviewGeometry(`edit ${selector}`)
  report.iAm.edits.push({ selector, edits, geometry })
  await iamNetwork(`edit ${selector}`)
  return geometry
}
async function fillIAmStatement(value) {
  return editIAm(IAM.statement, async () => {
    if (value !== '') {
      await action({ action: 'fill', selector: IAM.statement, value })
      return
    }
    // CatDesk fill('') assigns the DOM value before its synthetic input event;
    // React's value tracker therefore sees no change. Exercise a real deletion
    // instead, retaining the redraw, timing and exported single-block assertions.
    await evaluate(`document.querySelector(${JSON.stringify(IAM.statement)}).focus();document.querySelector(${JSON.stringify(IAM.statement)}).select()`)
    await action({ action: 'press', key: 'Backspace' })
    assert.equal((await iamDom()).statement, '')
  })
}
async function iamRange(selector, key) {
  return editIAm(selector, async () => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`)
    await action({ action: 'press', key })
  })
}
function compareIAmGeometry(preview, exported) {
  const ratio = exported.canvas[0] / preview.canvas[0]
  for (const name of ['left', 'right']) {
    assert.equal(Boolean(preview[name]), Boolean(exported[name]))
    if (!preview[name]) continue
    for (const key of ['x', 'y', 'width', 'height']) closeTo(exported[name][key] / ratio, preview[name][key], 2, `Preview/export ${name}.${key}`)
  }
  assert.deepEqual(exported.text.map((line) => line.value), preview.text.map((line) => line.value))
  closeTo(exported.backingAlpha, preview.backingAlpha, 1e-8, 'Preview/export backing')
}
async function commitIAmInput() {
  const before = await iamState()
  const raw = (await iamDom()).statement
  const editOffset = await evaluate('window.__p05.timings.edits.length')
  const spanOffset = await evaluate('window.__p05.timings.spans.length')
  // A real focus transition commits the input draft (including trailing space).
  // Keep it outside the export phase and outside its no-redraw baseline.
  await evaluate('window.__p05.stage(`product-edit`);document.querySelector(`.export-button`).focus()')
  if (raw !== raw.trim()) {
    await wait(`document.querySelector('.photo-preview canvas')?.dataset.renderSequence !== ${JSON.stringify(before.preview.renderSequence)}`)
    assert.equal((await iamDom()).statement, raw.trim())
  }
  await wait(`(() => {const p=window.__p05.canvasTrace.previewCommit,c=document.querySelector('.photo-preview canvas');return !!p && c?.dataset.renderSequence===p.sequence && performance.now()-p.at>=120 && document.querySelector('.export-button')?.disabled===false})()`)
  const after = await iamState()
  assert.deepEqual(after.counts, before.counts, 'Blur commit must not decode or start workers')
  const spans = await probeRecords('spans', spanOffset)
  assert.ok(!spans.some((span) => ['createImageBitmap', 'HTMLImageElement.load'].includes(span.kind)))
  const edits = await probeRecords('edits', editOffset)
  if (raw !== raw.trim()) {
    assert.equal(edits.length, 1, 'Observe the blur normalization separately from export')
    assert.ok(edits[0].elapsed <= 100 && edits[0].bitmapDelta === 0 && edits[0].workerDelta === 0, JSON.stringify(edits))
  }
  if (after.preview.renderSequence !== before.preview.renderSequence) await iamPreviewGeometry('committed input before export')
  report.iAm.commits ??= []
  report.iAm.commits.push({ raw, committed: (await iamDom()).statement, before: before.preview.renderSequence, after: after.preview.renderSequence, edits })
}
async function restoreIAmViewport(narrow) {
  const viewport = { width: narrow ? 390 : 1440, height: narrow ? 844 : 1000, deviceScaleFactor: 2 }
  // CatDesk screenshot restores host bounds; identical resize parameters may be cached.
  await action({ action: 'viewport', ...viewport, width: viewport.width + 1 })
  await action({ action: 'viewport', ...viewport })
  assert.equal(await evaluate('innerWidth'), viewport.width)
  assert.equal(await evaluate('innerHeight'), viewport.height)
  assert.equal(await evaluate('devicePixelRatio'), 2)
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true)
}
async function downloadIAm(source, options = {}, evidenceName) {
  await health(`I AM download: ${source.name}`)
  await commitIAmInput()
  const content = await iamDom()
  const beforeState = await iamState()
  const previewGeometry = iamLastPreview
  assert.ok(previewGeometry, 'Capture the actual preview geometry before exporting')
  const id = `${run}-iam-${++sequence}`
  const preview = await canvasFile(`iam-preview-${sequence}`)
  const before = new Set(await readdir(downloads))
  await resetIAmTrace()
  await evaluate(`window.__p05.beginDownload(${JSON.stringify(id)})`)
  let state, emitted, exportError
  try {
    await click('.export-button')
    await wait('!!document.querySelector(`.export-settings [role=alert]`) || (!!document.querySelector(`.export-receipt`) && !document.querySelector(`.export-button`).disabled)')
    state = await iamState()
  } catch (error) { exportError = error }
  finally {
    // A failed export/click must not leave the next test attached to this action.
    try { emitted = await evaluate('window.__p05.finishDownload()') }
    catch (error) {
      report.iAm.captureErrors ??= []
      report.iAm.captureErrors.push({ id, error: error.stack })
      exportError ??= error
    }
  }
  if (exportError) throw exportError
  assert.equal(emitted.length, 1, 'Exactly one Blob/download must belong to the current action')
  const expected = state.receipt.exportFilename
  assert.ok(expected?.includes('-i-am-slogan-'))
  assert.ok(Number(state.receipt.exportBytes) > 0)
  const dimensions = [source.width, source.height].map((value) => Math.max(1, Math.round(value * (options.scale ?? 100) / 100)))
  assert.equal(state.receipt.exportCanvas, dimensions.join('x'))
  assert.equal(state.receipt.exportPhoto, dimensions.join('x'))
  const geometry = await iamGeometry(content, dimensions, `export ${expected}`)
  compareIAmGeometry(previewGeometry, geometry)
  const stem = expected.replace(/\.(jpg|png)$/u, '')
  let downloaded
  for (let attempt = 0; attempt < 80; attempt++) {
    const names = (await readdir(downloads)).filter((name) => !before.has(name) && name.startsWith(stem) && /\.(jpg|png)$/u.test(name))
    if (names.length === 1 && (await stat(join(downloads, names[0]))).size === Number(state.receipt.exportBytes)) {
      downloaded = join(downloads, names[0]); break
    }
    await delay(250)
  }
  assert.ok(downloaded, `No completed I AM browser download for ${expected}`)
  const path = join(artifacts, `${sequence}-${expected}`)
  let verified, comparison, captured
  try {
    captured = await captureDownload(downloaded, path, state.receipt, emitted[0], {
      id, filename: `${source.name.replace(/\.[^.]+$/u, '')}-i-am-slogan-${options.scale ?? 100}pct.${options.format === 'png' ? 'png' : 'jpg'}`,
      format: `image/${options.format ?? 'jpeg'}`, canvas: dimensions.join('x'),
    })
    await rm(downloaded)
    // Hash, decoder and preview comparison all consume the same immutable read.
    verified = await verifyIAmExport(source, captured.bytes, { ...options, geometry, backing: content.backing, backingOpacity: content.backingOpacity })
    assert.equal(verified.size, Number(state.receipt.exportBytes))
    assert.equal(verified.hash, captured.identity.hash)
    comparison = await compareIAmPreviewToExport(preview, captured.bytes)
    assert.equal(comparison.exported.hash, verified.hash)
  } catch (error) {
    // The temporary export directory is always cleaned; retain failed pixels for diagnosis.
    const exportPath = join(evidence, `iam-failed-${sequence}-${expected}`)
    const previewPath = join(evidence, `iam-failed-${sequence}-preview.png`)
    await copyFile(captured ? path : downloaded, exportPath)
    await copyFile(preview, previewPath)
    report.iAm.failures ??= []
    report.iAm.failures.push({ id, emitted, receipt: state.receipt, name: source.name, options, geometry, exportPath, previewPath, error: error.stack })
    await save()
    throw error
  }
  assert.equal(state.urls, 0)
  assert.equal(state.workers, 0)
  assert.equal(state.bitmaps.length, 1)
  assert.ok(Math.max(...state.bitmaps[0]) <= 2048)
  assert.equal(state.canvases.length, 1)
  assert.equal(state.counts.bitmapCalls - beforeState.counts.bitmapCalls, 1, 'One original decode per I AM native export')
  assert.equal(state.counts.bitmapClosed - beforeState.counts.bitmapClosed, 1, 'Release the original export bitmap')
  assert.equal(state.counts.bitmapTransferred, beforeState.counts.bitmapTransferred)
  assert.equal(state.preview.renderSequence, beforeState.preview.renderSequence, 'Export must not change the editing preview')
  const item = { name: source.name, options, content, receipt: state.receipt, readback: captured.identity, verified, comparison, state }
  if (evidenceName) {
    // Keep the actual full-resolution download (not a thumbnail) and the canvas PNG.
    item.exportPath = join(evidence, `${evidenceName}-export.${verified.format === 'jpeg' ? 'jpg' : 'png'}`)
    item.previewPath = join(evidence, `${evidenceName}-preview.png`)
    await writeFile(item.exportPath, captured.bytes, { flag: 'wx' })
    await copyFile(preview, item.previewPath)
  }
  // Matrix evidence is persisted before any cross-export assertion can fail.
  report.iAm.samples.push(item)
  await iamNetwork(`download ${expected}`)
  await rm(path)
  await rm(preview)
  await save()
  return item
}

// P10 adds six-field pixel exports and the full 0/50/100% alpha matrix.
// This is only the suite watchdog; per-preview/edit performance budgets stay unchanged.
await test(`${phase} actual integrated-browser acceptance`, { timeout: 3_600_000 }, async (t) => {
  // Preserve the ENTIRE previous run, including screenshots and downloads, not just JSON.
  const archive = `${evidence}-before-${Date.now()}`
  try { await rename(evidence, archive); report.previousEvidence = archive }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  await mkdir(evidence, { recursive: true })
  await copyFile(new URL('../../src/styles/poetry-of-nature/cover.webp', import.meta.url), join(evidence, 'final-cover.webp'))
  await copyFile(new URL('../../src/styles/i-am-slogan/cover.webp', import.meta.url), join(evidence, 'iam-final-cover.webp'))
  report.testIdentity = Object.fromEntries(await Promise.all(['acceptance.test.mjs', 'probe.mjs', 'fixtures.mjs', '../assertions/ui-microcopy.ts'].map(async (name) =>
    [name, createHash('sha256').update(await readFile(new URL(name, import.meta.url))).digest('hex')])))
  fixtureRoot = await mkdtemp(join(tmpdir(), 'watermark-p08-sources-'))
  artifacts = await mkdtemp(join(tmpdir(), `watermark-p08-${run}-exports-`))
  report.artifacts = artifacts
  report.host = { platform: platform(), arch: arch(), cpu: cpus()[0]?.model, memory: totalmem() }
  t.after(async () => {
    report.finished = new Date().toISOString()
    await save()
    await rm(fixtureRoot, { recursive: true, force: true })
    await rm(artifacts, { recursive: true, force: true })
  })
  fixtures = await createFixtures(fixtureRoot)
  assert.equal(fixtures.length, 18, 'P07 must retain the complete 18-file matrix')
  // CatDesk can overwrite an identically named existing download instead of
  // appending a suffix. Use a unique source basename per run; never delete or
  // overwrite a user's pre-existing download to make the test pass.
  for (const fixture of fixtures) {
    const name = `${basename(fixtureRoot)}-${fixture.name}`
    const path = join(fixtureRoot, name)
    await rename(fixture.path, path)
    Object.assign(fixture, { name, path })
  }
  report.fixtures = fixtures
  await save()
  async function check(name, fn, { reset = true } = {}) {
    await t.test(name, async () => {
      try {
        activeCheck = name
        await health(`check: ${name}`)
        if (report.environment) { assert.equal(await evaluate('!!window.__p05'), true, 'Existing integrated tab/probe was lost'); if (reset) await resetOptions() }
        await fn()
        await noUiHints(`check complete: ${name}`)
        report.checks.push({ name, passed: true })
      }
      catch (error) { report.checks.push({ name, passed: false, error: error.stack }); throw error }
      finally { await save() }
    })
  }
  const find = (category) => fixtures.find((fixture) => fixture.category === category)
  await check('homepage, keyboard entry, EXIF automatic values and editable fields, title edits, palette and download', async () => {
    await action({ action: 'navigate', url: `${base}/` })
    await action({ action: 'viewport', width: 1440, height: 1000 })
    await snapshot('gallery')
    assert.equal(await evaluate('location.pathname'), galleryPath)
    assert.equal(await evaluate('document.querySelectorAll(`input[type=file]`).length'), 0)
    assert.equal(await evaluate('document.querySelector(`h1`)?.textContent.trim()'), '选择风格')
    assert.equal(await evaluate('document.querySelector(`.style-card h2`)?.textContent'), 'POETRY OF NATURE')
    assert.equal(await evaluate('[...document.querySelectorAll(`h2`)].some(e=>e.textContent.trim()===`风格集`)'), false)
    assert.equal(await evaluate('document.querySelector(`.style-subtitle`)?.textContent'), '自然成诗')
    assert.ok(await evaluate('document.querySelector(`.style-sample`)?.getAttribute(`src`)'))
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(editorLink)})?.getAttribute('aria-label')`), '使用此风格：POETRY OF NATURE')
    assert.equal(await evaluate('document.querySelectorAll(`.style-card`).length'), 2)
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(iamLink)})?.getAttribute('aria-label')`), '使用此风格：I AM SLOGAN')
    assert.equal(await evaluate('[...document.querySelectorAll(`.style-card h2`)].some(e=>e.textContent===`I AM SLOGAN`)'), true)
    await action({ action: 'navigate', url: `${base}/p08-missing` })
    await wait('document.querySelector(`h1`)?.textContent === `未找到页面或风格`')
    await snapshot('not-found')
    await click('.not-found a')
    await wait(`!!document.querySelector(${JSON.stringify(editorLink)})`)
    report.environment = await evaluate(`(${installProbe.toString()})()`)
    await evaluate(`document.querySelector(${JSON.stringify(editorLink)}).focus()`)
    await action({ action: 'press', key: 'Enter' })
    await wait('!!document.querySelector(`input[type=file]`)')
    await snapshot('editor-empty')
    assert.equal(await evaluate('document.querySelector(`h1`)?.textContent'), 'POETRY OF NATURE')
    assert.equal(await evaluate('document.querySelector(`.photo-workspace`)?.getAttribute(`aria-label`)'), '照片上传区域')
    assert.equal(await evaluate('document.querySelector(`input[type=file]`)?.getAttribute(`aria-label`)'), '选择本地照片')
    assert.equal(await evaluate('document.querySelector(`.photo-workspace`)?.textContent.trim()'), '选择照片')
    assert.equal(await evaluate('document.querySelector(`.upload-placeholder button`)?.textContent'), '选择照片')
    assert.equal(await evaluate('!!document.querySelector(`.photo-toolbar`)'), false)
    assert.equal(await evaluate('!!document.querySelector(`.editor-summary .summary-preview img`)'), true)
    assert.equal(await evaluate('!!document.querySelector(`.editor-summary h2, .editor-summary dl`)'), false)
    assert.equal(await paletteMessage(), null)
    assert.equal(await evaluate('document.querySelector(`#palette-status`)?.dataset.paletteStatus'), 'idle')
    assert.equal(await evaluate('document.querySelector(`#palette-status`)?.tagName'), 'DIV')
    assert.equal(await evaluate('document.querySelector(`#palette-status #palette-count`)?.disabled'), true)
    assert.equal(await evaluate('!!document.querySelector(`#palette-status p`)'), false)
    assert.equal(await evaluate('(()=>{const p=document.querySelector(`.palette-settings`).cloneNode(true);p.querySelectorAll(`label, select`).forEach(e=>e.remove());return p.textContent.trim()})()'), '')
    const missing = find('no-exif')
    const source = fixtures.find((fixture) => fixture.category === 'orientation' && fixture.orientation === 6)
    await health('font failure before first font load')
    await evaluate('window.__p05.fontLoad=document.fonts.load;document.fonts.load=()=>Promise.reject(new Error(`P07 injected font failure`))')
    try {
      await action({ action: 'upload', selector: 'input[type=file]', files: [source.path] })
      await wait('!!document.querySelector(`.photo-preview [role=alert]`) && !document.querySelector(`.export-button`).disabled')
      const fields = await evaluate('[...document.querySelectorAll(`.editor-fields input`)].map(e=>e.value)')
      assert.match((await current()).errors.join(' '), /字体加载失败/u)
      assert.equal(await evaluate('document.querySelector(`canvas`).width'), 0)
      await click('.export-button')
      await wait('!!document.querySelector(`.export-settings [role=alert]`)')
      assert.match((await current()).errors.join(' '), /字体加载失败/u)
      assert.equal(await evaluate('!!document.querySelector(`.export-receipt`)'), false)
      assert.deepEqual(await evaluate('[...document.querySelectorAll(`.editor-fields input`)].map(e=>e.value)'), fields)
      report.checks.push({ name: 'font failure blocks preview/export without fallback font', state: await current() })
      await snapshot('font-failure')
    } finally { await evaluate('document.fonts.load=window.__p05.fontLoad;delete window.__p05.fontLoad') }
    // Preserve source-EXIF, focus and selection checks for absent/populated values.
    // Actual six-field edits are exercised separately, without replacing these checks.
    for (const candidate of [missing, source]) {
      await upload(candidate)
      await snapshot(candidate === missing ? 'editor-no-exif' : 'editor-exif')
      const before = await current()
      for (const key of EXIF_KEYS) {
        const selector = `#editor-text-${key}`
        await click(selector)
        const selection = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.select();return {active:document.activeElement===e,text:e.value.slice(e.selectionStart,e.selectionEnd)}})()`)
        assert.equal(selection.active, true)
        assert.equal(selection.text, candidate.exifContent[key])
      }
      await exifDom(candidate)
      const after = await current()
      assert.equal(after.preview.renderSequence, before.preview.renderSequence)
      assert.deepEqual(after.counts, before.counts)
      assert.equal(after.palette.paletteJob, before.palette.paletteJob)
    }
    await snapshot('editor-loaded')
    assert.equal(await evaluate('document.querySelector(`.photo-toolbar button`)?.textContent'), '更换照片')
    assert.equal(await evaluate('!!document.querySelector(`.upload-placeholder`)'), false)
    // Preserve all seven original title-edit timing samples alongside the six-field edits.
    for (let i = 0; i < 7; i++) {
      const old = await evaluate('document.querySelector(`canvas`).dataset.renderSequence')
      await evaluate('window.__p05.lines.length=0')
      await action({ action: 'fill', selector: '#editor-text-title', value: i === 6 ? 'poetry of winter' : `poetry of winter ${i + 1}` })
      await wait(`document.querySelector('canvas').dataset.renderSequence !== ${JSON.stringify(old)}`)
    }
    const fields = ['poetry of winter', ...EXIF_KEYS.map((key) => source.exifContent[key])]
    assert.deepEqual(await evaluate('[...document.querySelectorAll(`.editor-fields input`)].map(e=>e.value)'), fields)
    const dimensions = await evaluate('(()=>{const c=document.querySelector(`canvas`);return `${c.width}x${c.height}`})()')
    await canvasText(source, fields[0], dimensions)
    const edit = await evaluate('window.__p05.timings.edits')
    report.edits = edit
    assert.equal(edit.length, 7)
    assert.ok(edit.every((value) => value.bitmapDelta === 0 && value.workerDelta === 0 && value.paletteJobBefore === value.paletteJobAfter))
    assert.ok(edit.every((value) => value.elapsed <= 100), JSON.stringify(edit))
    await paletteCheck(4)
    await paletteCheck(5)
    const preview = await canvasFile('edited-preview')
    const exported = await download(source, {}, true)
    report.layoutComparison = await comparePreviewToExport(preview, exported.path)
    await copyFile(preview, join(evidence, 'edited-preview.png'))
    assert.equal(await evaluate('[...document.querySelectorAll(`label`)].some(e=>/GPS|纬度|经度/i.test(e.textContent))'), false)
    await snapshot('editor-edited')
  })
  await check('Poetry six EXIF fields edit from source and empty values into preview and real JPEG/PNG pixels', async () => {
    for (const source of [find('no-exif'), fixtures.find((fixture) => fixture.category === 'orientation' && fixture.orientation === 6)]) {
      await upload(source) // Always verify real source EXIF before any override.
      await editPoetryExif(source, source.category === 'no-exif' ? 'poetry-empty-exif-edited' : 'poetry-source-exif-edited')
      await upload(source) // Reimport restores source metadata, not stale overrides.
      await exifDom(source)
    }
  })
  await check('18-file matrix, full-size decoded downloads and direction pixels', async () => {
    for (const source of fixtures) {
      await health(`matrix: ${source.name}`)
      if (!source.valid) {
        const before = await evaluate('[...document.querySelectorAll(`.editor-fields input`)].map(e=>e.value)')
        await action({ action: 'upload', selector: 'input[type=file]', files: [source.path] })
        await wait('!!document.querySelector(`[role=alert]`)')
        const error = await evaluate('document.querySelector(`[role=alert]`).textContent')
        assert.match(error, source.category === 'corrupt' ? /解码失败/u : /不支持/u)
        assert.deepEqual(await evaluate('[...document.querySelectorAll(`.editor-fields input`)].map(e=>e.value)'), before)
        report.checks.push({ name: source.name, error, recovered: (await upload(find('no-exif'))).errors.length === 0 })
        continue
      }
      await upload(source)
      if (['orientation', 'orientation-square', 'large'].includes(source.category)) {
        assert.match(await evaluate('document.querySelectorAll(`.editor-fields input`)[2].value'), /P07 SYNTHETIC/u)
      }
      if (source.category === 'light') {
        const colors = JSON.parse((await current()).palette.paletteColors)
        assert.ok(colors.every((color) => color.match(/[a-f\d]{2}/giu).every((v) => parseInt(v, 16) > 200)))
      }
      if (source.category === 'dark' || source.category === 'black') {
        assert.ok(JSON.parse((await current()).palette.paletteColors).every((color) => color.match(/[a-f\d]{2}/giu).every((v) => parseInt(v, 16) < 70)))
      }
      if (['black', 'white', 'solid'].includes(source.category)) { await paletteCheck(4); await paletteCheck(5) }
      const png = source.format === 'png'
      await select('.export-settings label:nth-of-type(1) select', 100)
      await select('.export-settings label:nth-of-type(2) select', png ? 'image/png' : 'image/jpeg')
      if (png) assert.equal(await evaluate('document.querySelector(`input[type=range]`).disabled'), true)
      const preview = await canvasFile(source.name)
      const result = await download(source, { format: png ? 'png' : 'jpeg' }, ['large', 'portrait', 'orientation-square', 'alpha'].includes(source.category))
      const comparison = await comparePreviewToExport(preview, result.path)
      report.samples.at(-1).comparison = comparison.errors
      if (['large', 'portrait', 'alpha', 'light', 'dark', 'orientation-square'].includes(source.category)) await copyFile(preview, join(evidence, `${source.category}-preview.png`))
      if (!['large', 'portrait', 'orientation-square', 'alpha'].includes(source.category)) await rm(result.path)
      await rm(preview)
      await save()
    }
    await select('.export-settings label:nth-of-type(2) select', 'image/jpeg')
  })
  await check('75/50/25 scaling, JPEG quality only changes bytes, PNG disables quality', async () => {
    const source = find('large')
    await upload(source)
    const editOffset = await evaluate('window.__p05.timings.edits.length')
    for (let i = 0; i < 30; i++) {
      const old = await evaluate('document.querySelector(`canvas`).dataset.renderSequence')
      await action({ action: 'fill', selector: '.editor-fields input', value: `large photo edit ${i + 1}` })
      await wait(`document.querySelector('canvas').dataset.renderSequence !== ${JSON.stringify(old)}`)
    }
    report.largeEdits = (await probeRecords('edits')).slice(editOffset)
    assert.equal(report.largeEdits.length, 30)
    assert.ok(report.largeEdits.every((edit) => edit.elapsed <= 100 && edit.bitmapDelta === 0 && edit.workerDelta === 0 && edit.paletteJobBefore === edit.paletteJobAfter), JSON.stringify(report.largeEdits))
    for (const scale of [75, 50, 25]) {
      await select('.export-settings label:nth-of-type(1) select', scale)
      const exported = await download(source, { scale }, scale === 25)
      if (scale !== 25) await rm(exported.path)
    }
    const high = report.samples.at(-1).verified
    await evaluate('document.querySelector(`input[type=range]`).focus()')
    await action({ action: 'press', key: 'Home' })
    assert.equal(await evaluate('document.querySelector(`input[type=range]`).value'), '10')
    const low = await download(source, { scale: 25, quality: 10 }, true)
    assert.deepEqual(low.verified.canvas, high.canvas)
    assert.ok(low.verified.size < high.size)
    await select('.export-settings label:nth-of-type(2) select', 'image/png')
    assert.equal(await evaluate('document.querySelector(`input[type=range]`).disabled'), true)
    await download(source, { scale: 25, format: 'png', quality: 10 }, true)
    await select('.export-settings label:nth-of-type(2) select', 'image/jpeg')
    await evaluate('document.querySelector(`input[type=range]`).focus()')
    await action({ action: 'press', key: 'End' })
    for (let i = 0; i < 8; i++) await action({ action: 'press', key: 'ArrowLeft' })
    assert.equal(await evaluate('document.querySelector(`input[type=range]`).value'), '92')
    await select('.export-settings label:nth-of-type(1) select', 100)
  })
  await check('ten replacements and ten original-size exports release resources', async () => {
    await collectProbe(true)
    for (let i = 0; i < 10; i++) {
      await health(`continuous cycle ${i + 1}/10`)
      const before = await current()
      const source = i % 2 === 0 ? find('large') : find('portrait')
      await upload(source)
      const result = await download(source)
      await collectProbe(true)
      const state = await current()
      assert.equal(state.urls, 0)
      assert.equal(state.workers, 0)
      assert.equal(state.counts.bitmapCalls - before.counts.bitmapCalls, 3)
      assert.equal(state.counts.bitmapClosed - before.counts.bitmapClosed, 2)
      assert.equal(state.counts.bitmapTransferred - before.counts.bitmapTransferred, 1)
      assert.equal(state.bitmaps.length, 1)
      assert.ok(Math.max(...state.bitmaps[0]) <= 2048)
      assert.equal(state.canvases.length, 1)
      assert.equal(state.counts.workerCreated, state.counts.workerTerminated)
      assert.equal(state.receipt.exportPhoto, `${source.width}x${source.height}`)
      report.cycles.push(state)
      await rm(result.path)
      await save()
    }
    assert.equal(report.cycles.length, 10, 'P07 must retain all ten replacement/export cycles')
    const heaps = report.cycles.map((state) => state.heap?.used).filter(Number.isFinite)
    assert.equal(heaps.length, 10, 'JS heap telemetry is required for this Chromium run')
    const mean = heaps.reduce((sum, value) => sum + value, 0) / heaps.length
    const slope = heaps.reduce((sum, value, i) => sum + (i - 4.5) * (value - mean), 0) / 82.5
    const span = Math.max(...heaps) - Math.min(...heaps)
    report.memory = { heaps, slopeBytesPerCycle: slope, spanBytes: span,
      limits: { slope: 256 * 1024, span: 8 * 1024 ** 2 },
      caveat: 'JS heap only, permits bounded probe/bookkeeping overhead; no forced GC or renderer/GPU memory claim.' }
    await click('.back-link')
    await wait('!document.querySelector(`input[type=file]`)')
    const unmounted = await current()
    report.unmounted = unmounted
    assert.equal(unmounted.urls, 0)
    assert.equal(unmounted.workers, 0)
    assert.equal(unmounted.bitmaps.length, 0)
    assert.equal(unmounted.canvases.length, 0)
    assert.ok(heaps.some((value, i) => i > 0 && value <= heaps[i - 1]), `Sustained monotonic growth: ${heaps}`)
    assert.ok(slope < 256 * 1024 && span < 8 * 1024 ** 2, JSON.stringify(report.memory))
    await click(editorLink)
    await wait('!!document.querySelector(`input[type=file]`)')
  })
  await check('capability fallback matrix preserves orientation and actual export', async () => {
    try { for (const mode of ['resize-rejects', 'resize-ignored', 'no-offscreen', 'no-worker', 'no-apis']) {
      await health(`fallback: ${mode}`)
      await evaluate(`window.__p05.fallback(${JSON.stringify(mode)})`)
      const source = mode === 'resize-ignored' ? find('large') : fixtures.find((f) => f.category === 'orientation' && f.orientation === 6)
      const state = await upload(source)
      if (mode.startsWith('resize') || mode === 'no-apis') assert.equal(state.photo.decodePath, 'canvas-fallback')
      if (['no-offscreen', 'no-worker', 'no-apis'].includes(mode)) assert.equal(state.palette.paletteMode, 'main-thread')
      const result = await download(source)
      if (['no-offscreen', 'no-apis'].includes(mode)) assert.equal(result.state.receipt.exportPath, 'html-canvas')
      report.checks.push({ name: mode, state })
      await rm(result.path)
    }
    } finally { await evaluate('window.__p05.fallback(`native`)') }
  })
  await check('visible encoding and canvas errors preserve edits and retry at 100%', async () => {
    const source = find('no-exif')
    await upload(source)
    const fields = await evaluate('[...document.querySelectorAll(`.editor-fields input`)].map(e=>e.value)')
    for (const failure of ['encoding', 'capacity']) {
      await health(`error recovery: ${failure}`)
      await evaluate(`(()=>{const p=OffscreenCanvas.prototype;window.__p05.originalEncode=p.convertToBlob;window.__p05.originalContext=p.getContext;if(${JSON.stringify(failure)}==='encoding'){p.convertToBlob=()=>Promise.reject(new Error('P07 injected encoder failure'))}else{p.getContext=function(...args){const ctx=window.__p05.originalContext.apply(this,args);if(ctx){ctx.getImageData=()=>{throw new Error('P07 injected allocation failure')}}return ctx}}})()`)
      try {
        await click('.export-button')
        await wait('!!document.querySelector(`.export-settings [role=alert]`)')
        const state = await current()
        assert.match(state.errors.join(' '), failure === 'encoding' ? /编码失败/u : /画布/u)
        assert.match(state.errors.join(' '), /未降低尺寸/u)
        assert.deepEqual(await evaluate('[...document.querySelectorAll(`.editor-fields input`)].map(e=>e.value)'), fields)
        assert.equal(await evaluate('!!document.querySelector(`.export-receipt`)'), false)
        report.checks.push({ name: `injected-${failure}`, state })
        await snapshot(`export-${failure}-failure`)
      } finally {
        await evaluate('OffscreenCanvas.prototype.convertToBlob=window.__p05.originalEncode;OffscreenCanvas.prototype.getContext=window.__p05.originalContext;delete window.__p05.originalEncode;delete window.__p05.originalContext')
      }
      const result = await download(source)
      assert.equal(result.state.receipt.exportPhoto, `${source.width}x${source.height}`)
      await rm(result.path)
    }
  })
  await check('palette failure is explicit, retry restores deterministic colors and download', async () => {
    const source = find('no-exif')
    await upload(source)
    const initial = JSON.parse((await current()).palette.paletteColors)
    await evaluate('window.__p05.fallback(`no-worker`);window.__p05.sampleRead=OffscreenCanvasRenderingContext2D.prototype.getImageData;OffscreenCanvasRenderingContext2D.prototype.getImageData=function(...args){if(this.canvas.width<=320&&this.canvas.height<=320)throw new Error(`P07 injected sample read failure`);return window.__p05.sampleRead.apply(this,args)}')
    try {
      await select('#palette-count', 4)
      await wait('document.querySelector(`#palette-status`).dataset.paletteStatus===`fallback` && document.querySelector(`canvas`).dataset.paletteColors===document.querySelector(`#palette-status`).dataset.paletteColors')
      const state = await current()
      assert.deepEqual(JSON.parse(state.palette.paletteColors), Array(4).fill('#8a8a84'))
      assert.equal(await paletteMessage(), '主色提取失败：P07 injected sample read failure')
      await snapshot('palette-fallback')
      assert.equal(await evaluate('document.querySelector(`.export-button`).disabled'), false)
      report.checks.push({ name: 'palette explicit neutral fallback', state })
    } finally {
      await evaluate('OffscreenCanvasRenderingContext2D.prototype.getImageData=window.__p05.sampleRead;delete window.__p05.sampleRead;window.__p05.fallback(`native`)')
    }
    await paletteCheck(5)
    assert.deepEqual(JSON.parse((await current()).palette.paletteColors), initial)
    const four = (await paletteCheck(4)).p
    await paletteCheck(5)
    assert.deepEqual((await paletteCheck(4)).p, four)
    const result = await download(source)
    await rm(result.path)
    await paletteCheck(5)
  })
  await check('late import and cancelled exports never replace newer content or download', async () => {
    const source = find('no-exif')
    await upload(source)
    // Hold one real native decode result, then replace it with a newer real upload.
    await evaluate(`window.__p05.decode=window.createImageBitmap;window.__p05.decodeDone=false;window.createImageBitmap=function(...args){if(args[0]?.name===${JSON.stringify(find('portrait').name)}&&args[1]?.resizeWidth){return new Promise(resolve=>{window.__p05.releaseDecode=resolve}).then(()=>window.__p05.decode.apply(this,args)).then(value=>{window.__p05.decodeDone=true;return value})}return window.__p05.decode.apply(this,args)}`)
    try {
      await action({ action: 'upload', selector: 'input[type=file]', files: [find('portrait').path] })
      await wait('typeof window.__p05.releaseDecode===`function`')
      await upload(source)
      await evaluate('window.__p05.releaseDecode()')
      await wait('window.__p05.decodeDone && window.__p05.report().urls===0 && window.__p05.report().bitmaps.length===1')
      const state = await current()
      assert.ok(state.info.includes(source.name))
      assert.equal(state.workers, 0)
      report.checks.push({ name: 'late original import released without stale commit', state })
    } finally { await evaluate('window.createImageBitmap=window.__p05.decode;window.__p05.releaseDecode?.();delete window.__p05.decode;delete window.__p05.releaseDecode') }
    for (const cancellation of ['edit', 'replacement', 'unmount']) {
      await health(`export cancellation: ${cancellation}`)
      await upload(source)
      await evaluate('window.__p05.encode=OffscreenCanvas.prototype.convertToBlob;window.__p05.anchor=HTMLAnchorElement.prototype.click;window.__p05.downloadClicks=0;window.__p05.encodeCalls=0;window.__p05.encodeDone=false;HTMLAnchorElement.prototype.click=function(...args){if(this.download)window.__p05.downloadClicks++;return window.__p05.anchor.apply(this,args)};OffscreenCanvas.prototype.convertToBlob=function(...args){window.__p05.encodeCalls++;return new Promise(resolve=>{window.__p05.releaseEncode=resolve}).then(()=>window.__p05.encode.apply(this,args)).then(blob=>{window.__p05.encodeDone=true;return blob})}')
      try {
        await click('.export-button')
        await wait('typeof window.__p05.releaseEncode===`function`')
        assert.equal(await evaluate('document.querySelector(`.export-button`).disabled'), true)
        await evaluate('document.querySelector(`.export-button`).click();document.querySelector(`.export-button`).click()')
        assert.equal(await evaluate('window.__p05.encodeCalls'), 1)
        if (cancellation === 'edit') await action({ action: 'fill', selector: '.editor-fields input', value: 'cancel old export' })
        else if (cancellation === 'replacement') await upload(find('portrait'))
        else { await click('.back-link'); await wait('!document.querySelector(`input[type=file]`)') }
        await evaluate('window.__p05.releaseEncode()')
        await wait('window.__p05.encodeDone && !document.querySelector(`.export-settings[aria-busy=true]`)')
        const state = await current()
        assert.equal(await evaluate('window.__p05.downloadClicks'), 0)
        assert.equal(await evaluate('!!document.querySelector(`.export-receipt`)'), false)
        assert.equal(state.urls, 0)
        assert.equal(state.workers, 0)
        assert.equal(state.bitmaps.length, cancellation === 'unmount' ? 0 : 1)
        assert.equal(state.canvases.length, cancellation === 'unmount' ? 0 : 1)
        assert.deepEqual(state.errors, [])
        report.checks.push({ name: `cancel-export-${cancellation}`, state })
      } finally { await evaluate('OffscreenCanvas.prototype.convertToBlob=window.__p05.encode;HTMLAnchorElement.prototype.click=window.__p05.anchor;window.__p05.releaseEncode?.();delete window.__p05.encode;delete window.__p05.anchor;delete window.__p05.releaseEncode') }
      if (cancellation === 'unmount') { await click(editorLink); await wait('!!document.querySelector(`input[type=file]`)'); await upload(source) }
      const result = await download(cancellation === 'replacement' ? find('portrait') : source)
      await rm(result.path)
    }
  })
  await check('drag/drop and 390px layout with real download', async () => {
    await action({ action: 'viewport', width: 390, height: 844 })
    const source = find('no-exif')
    const bytes = [...await readFile(source.path)]
    await evaluate(`(()=>{const f=new File([new Uint8Array(${JSON.stringify(bytes)})],${JSON.stringify(source.name)},{type:'image/jpeg'});const d=new DataTransfer();d.items.add(f);document.querySelector('.photo-workspace').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:d}));})()`)
    await wait('document.querySelector(`#palette-status`)?.dataset.paletteStatus === `ready` && !document.querySelector(`.export-button`).disabled')
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true)
    await snapshot('narrow-editor')
    await download(source, {}, true)
    await click('.back-link')
    await wait('!document.querySelector(`input[type=file]`)')
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true)
    await snapshot('narrow-gallery')
    await click(editorLink)
    await wait('!!document.querySelector(`.upload-placeholder`)')
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true)
    await snapshot('narrow-editor-empty')
    await action({ action: 'viewport', width: 1440, height: 1000 })
  })
  await check('performance budgets are asserted, never downscaled to pass', async () => {
    await collectProbe()
    assert.ok(report.timings.spans.some((span) => span.kind === 'HTMLCanvasElement.toDataURL' && span.stage === 'test-evidence'))
    assert.ok(report.timings.spans.some((span) => span.kind === 'createImageBitmap' && span.stage === 'product-export'))
    assert.ok(report.timings.spans.some((span) => span.kind === 'OffscreenCanvas.convertToBlob' && span.stage === 'product-export'))
    const overlap = (a, b) => Math.max(0, Math.min(a.start + a.duration, b.start + b.duration) - Math.max(a.start, b.start))
    report.attribution = report.timings.longTasks.map((task) => ({ ...task,
      spans: report.timings.spans.filter((span) => overlap(task, span) > 0).map((span) => ({ ...span,
        overlapMs: overlap(task, span), syncOverlapMs: overlap(task, { ...span, duration: span.detail.syncMs ?? span.duration }) })),
      caveat: 'Temporal overlap only; async wall duration is not main-thread CPU. Synchronous native call overlap identifies directly observed blocking.' }))
    await save()
    assert.deepEqual(report.timings.runtimeErrors, [], 'No uncaught runtime errors or unhandled rejections')
    const large = report.timings.imports.filter((entry) => entry.name === find('large').name)
    assert.ok(large.length >= 6)
    assert.ok(large.every((entry) => entry.elapsed <= 2000), JSON.stringify(large))
    assert.ok(report.edits.every((entry) => entry.elapsed <= 100))
    report.performance = {
      previewMs: large.map((entry) => entry.elapsed), textMs: report.edits.map((entry) => entry.elapsed),
      export100Ms: report.samples.filter((entry) => entry.name === find('large').name && entry.verified.scale === 100).map((entry) => Number(entry.receipt.exportMs)),
      workerMs: report.cycles.map((entry) => Number(entry.palette.paletteMs)), longTasks: report.timings.longTasks,
    }
  })
  // Poetry's complete legacy matrix/budgets and added EXIF edits run before enabling I AM hooks.
  await check('I AM gallery entry, defaults, normalized text, geometry controls and live exports', async () => {
    await collectProbe(true)
    if (await evaluate('!!document.querySelector(`input[type=file]`)')) {
      await click('.back-link')
      await wait('!document.querySelector(`input[type=file]`)')
    }
    iamWorkerBaseline = (await current()).counts.workerCreated
    await evaluate('window.__p05.canvasTrace.enabled=true;window.__p05.network.enabled=true;window.__p05.network.since=performance.now()')
    await click(iamLink)
    await wait('document.querySelector(`h1`)?.textContent===`I AM SLOGAN` && !!document.querySelector(`input[type=file]`)')
    assert.equal(await evaluate('location.pathname'), `${galleryPath}editor/i-am-slogan`)
    await snapshot('iam-editor-empty')
    await iamDom(true)
    await iamState()
    const source = find('no-exif')
    await uploadIAm(source)
    await iamDom(true)
    await select('.export-settings label:nth-of-type(2) select', 'image/png')
    const randomInitial = await downloadIAm(source, { format: 'png' }, 'iam-default')
    assert.ok(INITIAL_STATEMENTS.map((value) => value.toUpperCase()).includes(randomInitial.verified.watermark.geometry.text[1].value))
    const fill = fillIAmStatement
    // Preserve the original normalization/hash and geometry regression with explicit input.
    await fill('STILL BLOOMING')
    const initial = await downloadIAm(source, { format: 'png' }, 'iam-explicit-still-blooming')
    await fill('another statement')
    await fill('  still   blooming  ')
    assert.deepEqual(iamLastPreview.text.map((line) => line.value), ['I AM', 'STILL BLOOMING'])
    const normalized = await downloadIAm(source, { format: 'png' })
    assert.equal(normalized.verified.hash, initial.verified.hash, 'Whitespace/case normalization must preserve rendered pixels')
    await fill('go') // Short enough that 150% does not hit the 86% width clamp.
    const half = await iamRange(IAM.scale, 'Home')
    assert.equal((await iamDom()).watermarkScale, 50)
    await downloadIAm(source, { format: 'png' }, 'iam-size-50')
    const large = await iamRange(IAM.scale, 'End')
    assert.equal((await iamDom()).watermarkScale, 150)
    closeTo(large.left.height / half.left.height, 3, 0.06, '50% / 150% height ratio')
    closeTo(large.width / half.width, 3, 0.06, '50% / 150% width ratio')
    await downloadIAm(source, { format: 'png' }, 'iam-size-150')
    for (const position of ['upper', 'lower', 'center']) {
      await editIAm(IAM.position, () => select(IAM.position, JSON.stringify(position)))
      assert.equal((await iamDom()).position, position)
      await downloadIAm(source, { format: 'png' }, `iam-position-${position}`)
    }
    const clear = await downloadIAm(source, { format: 'png' })
    await editIAm(IAM.backing, () => click(IAM.backing))
    assert.equal((await iamDom()).backing, true)
    assert.equal((await iamDom()).backingOpacity, 50)
    closeTo(iamLastPreview.backingAlpha, 0.5, 1 / 255, 'Default backing is 50%, not 18%')
    const backed = await downloadIAm(source, { format: 'png' }, 'iam-backing')
    assert.notEqual(backed.verified.hash, clear.verified.hash)
    await editIAm(IAM.backing, () => click(IAM.backing))
    const restored = await downloadIAm(source, { format: 'png' })
    assert.equal(restored.verified.hash, clear.verified.hash, 'Backing off must restore transparent pixels exactly')
    await fill('  hello   世界 café Ω éßω  ')
    assert.deepEqual(iamLastPreview.text.map((line) => line.value), ['I AM', 'HELLO 世界 CAFé Ω éßω'])
    await downloadIAm(source, { format: 'png' }, 'iam-unicode')
    const maxLength = (await iamDom()).maxLength
    const longLength = Math.min(maxLength, 64)
    await fill('W'.repeat(longLength))
    assert.equal((await iamDom()).statement.length, longLength)
    const long = iamLastPreview
    assert.ok(long.width <= long.canvas[0] * 0.86 + 1)
    assert.ok(long.left.height < large.left.height, 'Long statement must shrink the entire watermark')
    closeTo(long.left.width / long.left.height, large.left.width / large.left.height, 0.04, 'Long-text proportional prefix scaling')
    await downloadIAm(source, { format: 'png' }, 'iam-long-text')
    // Exercise the length limit independently of the legibility of tiny maximum-length text.
    if (longLength !== maxLength) await fill('W'.repeat(maxLength))
    await evaluate(`document.querySelector(${JSON.stringify(IAM.statement)}).focus()`)
    await action({ action: 'press', key: 'End' })
    await action({ action: 'press', key: 'X' })
    assert.equal((await iamDom()).statement.length, maxLength, 'Typing cannot exceed maxlength')
    await fill('')
    assert.equal(iamLastPreview.right, null)
    await downloadIAm(source, { format: 'png' }, 'iam-empty-statement')
    await fill('restored')
    await fill('   ')
    assert.equal(iamLastPreview.right, null)
    await editIAm(IAM.backing, () => click(IAM.backing))
    assert.equal(iamLastPreview.right, null)
    assert.equal(iamLastPreview.backingAlpha, 0)
    await downloadIAm(source, { format: 'png' })
    await fill('still blooming')
    assert.ok(iamLastPreview.right)
    await downloadIAm(source, { format: 'png' }, 'iam-restored-statement')
    await snapshot('iam-editor-edited')
    await iamNetwork('I AM controls complete')
  }, { reset: false })
  await check('I AM all three route initializations, uppercase rendering and statement persistence', async () => {
    const source = find('no-exif')
    report.iAm.initializations ??= []
    for (const [index, value] of [0, 0.5, 1 - Number.EPSILON].entries()) {
      await click('.back-link')
      await wait('!document.querySelector(`input[type=file]`)')
      await health(`I AM fresh route branch ${index}`)
      // Bound the override to SPA mounting only. Restore BEFORE any import, edit,
      // export, probe creation or performance measurement; StrictMode may initialize twice.
      await evaluate(`(()=>{if(window.__p05.initialRandom)throw new Error('Random override already active');const original=Math.random;window.__p05.initialRandom={original,value:${value},calls:0};Math.random=()=>{window.__p05.initialRandom.calls++;return window.__p05.initialRandom.value}})()`)
      let randomCalls
      try {
        await click(iamLink)
        await wait('document.querySelector(`h1`)?.textContent===`I AM SLOGAN` && !!document.querySelector(`.upload-placeholder`)')
        randomCalls = await evaluate('window.__p05.initialRandom.calls')
        assert.ok(randomCalls >= 1, 'Fresh route must request an initial random value')
      } finally {
        assert.equal(await evaluate('(()=>{const original=window.__p05.initialRandom.original;Math.random=original;delete window.__p05.initialRandom;return Math.random===original})()'), true)
      }
      await uploadIAm(source)
      const initial = await iamDom(true)
      assert.equal(initial.statement, INITIAL_STATEMENTS[index])
      assert.deepEqual(iamLastPreview.text.map((line) => line.value), ['I AM', INITIAL_STATEMENTS[index].toUpperCase()])
      await uploadIAm(find('solid'))
      assert.equal((await iamDom()).statement, initial.statement, 'Replacement must not select a new default')
      await editIAm(IAM.position, () => select(IAM.position, JSON.stringify('upper')))
      await iamRange(IAM.scale, 'Home')
      await editIAm(IAM.backing, () => click(IAM.backing))
      await iamRange(IAM.backingOpacity, 'End')
      await iamRange(IAM.backingOpacity, 'ArrowLeft')
      assert.equal((await iamDom()).backingOpacity, 99, 'Opacity changes in actual 1% keyboard steps')
      await iamRange(IAM.backingOpacity, 'End')
      assert.equal((await iamDom()).statement, initial.statement, 'Geometry/backing redraw must not rerandomize')
      await select('.export-settings label:nth-of-type(2) select', 'image/png')
      await downloadIAm(find('solid'), { format: 'png' }, `iam-initial-branch-${index}`)
      await fillIAmStatement(`my chosen words ${index}`)
      const manual = (await iamDom()).statement
      await uploadIAm(source)
      assert.equal((await iamDom()).statement, manual, 'User text survives successful replacement')
      report.iAm.initializations.push({ random: value, randomCalls, initial, manual, geometry: iamLastPreview })
      await iamNetwork(`I AM initial branch ${index}`)
    }
    assert.equal(report.iAm.initializations.length, 3)
  }, { reset: false })
  await check('I AM landscape/portrait, EXIF 3/6/8, square, both formats at every scale, quality and release', async () => {
    // Re-enter via SPA to reset defaults without replacing the continuous probe identity.
    await click('.back-link')
    await wait('!document.querySelector(`input[type=file]`)')
    const unmounted = await current()
    assert.equal(unmounted.urls, 0)
    assert.equal(unmounted.workers, 0)
    assert.equal(unmounted.bitmaps.length, 0)
    assert.equal(unmounted.canvases.length, 0)
    await click(iamLink)
    await wait('!!document.querySelector(`input[type=file]`)')
    await iamDom(true)
    const sources = [find('large'), find('portrait'), ...fixtures.filter((source) => source.category === 'orientation' && [3, 6, 8].includes(source.orientation)), find('orientation-square')]
    assert.deepEqual(sources.slice(0, 2).map((source) => [source.width, source.height]), [[6000, 4000], [4000, 6000]])
    for (const source of sources) {
      await health(`I AM matrix ${source.name}`)
      await uploadIAm(source)
      await iamDom(true)
      const scales = ['large', 'portrait'].includes(source.category) ? [100, 75, 50, 25] : [100]
      for (const scale of scales) for (const format of ['jpeg', 'png']) {
        await select('.export-settings label:nth-of-type(1) select', scale)
        await select('.export-settings label:nth-of-type(2) select', `image/${format}`)
        assert.equal(await evaluate(`document.querySelector(${JSON.stringify(QUALITY)}).disabled`), format === 'png')
        // The watermark slider is independent from the PNG-disabled JPEG quality slider.
        assert.equal(await evaluate(`document.querySelector(${JSON.stringify(IAM.scale)}).disabled`), false)
        await downloadIAm(source, { scale, format }, scale === 100 ? `iam-${source.category}-${source.orientation}-${format}` : undefined)
      }
      report.iAm.cycles.push(await iamState())
    }
    assert.equal(report.iAm.cycles.length, 6)
    const source = find('large')
    await uploadIAm(source)
    for (let index = 0; index < 7; index++) {
      await editIAm(IAM.statement, () => action({ action: 'fill', selector: IAM.statement, value: `large photo ${index + 1}` }))
    }
    await select('.export-settings label:nth-of-type(1) select', 25)
    await select('.export-settings label:nth-of-type(2) select', 'image/jpeg')
    await evaluate(`document.querySelector(${JSON.stringify(QUALITY)}).focus()`)
    await action({ action: 'press', key: 'End' })
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(QUALITY)}).value`), '100')
    const high = await downloadIAm(source, { scale: 25, quality: 100 }, 'iam-quality-100')
    await evaluate(`document.querySelector(${JSON.stringify(QUALITY)}).focus()`)
    await action({ action: 'press', key: 'Home' })
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(QUALITY)}).value`), '10')
    const low = await downloadIAm(source, { scale: 25, quality: 10 }, 'iam-quality-10')
    assert.deepEqual(low.verified.canvas, high.verified.canvas)
    assert.deepEqual(low.verified.watermark.geometry, high.verified.watermark.geometry)
    assert.ok(low.verified.size < high.verified.size)
    await select('.export-settings label:nth-of-type(2) select', 'image/png')
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(QUALITY)}).disabled`), true)
    const pngLow = await downloadIAm(source, { scale: 25, format: 'png', quality: 10 }, 'iam-quality-png')
    await select('.export-settings label:nth-of-type(2) select', 'image/jpeg')
    await evaluate(`document.querySelector(${JSON.stringify(QUALITY)}).focus()`)
    await action({ action: 'press', key: 'End' })
    await select('.export-settings label:nth-of-type(2) select', 'image/png')
    const pngHigh = await downloadIAm(source, { scale: 25, format: 'png', quality: 100 })
    assert.equal(pngHigh.verified.hash, pngLow.verified.hash, 'JPEG quality must not alter PNG bytes')
    await iamNetwork('I AM matrix complete')
    await collectProbe()
    assert.deepEqual(report.timings.runtimeErrors, [])
    const imports = report.iAm.imports.filter((entry) => entry.name === source.name)
    assert.ok(imports.length >= 2)
    assert.ok(imports.every((entry) => entry.state.lastImport?.elapsed <= 2000), JSON.stringify(imports.map((entry) => entry.state.lastImport)))
    await click('.back-link')
    await wait('!document.querySelector(`input[type=file]`)')
    report.iAm.unmounted = await current()
    assert.equal(report.iAm.unmounted.urls, 0)
    assert.equal(report.iAm.unmounted.workers, 0)
    assert.equal(report.iAm.unmounted.bitmaps.length, 0)
    assert.equal(report.iAm.unmounted.canvases.length, 0)
    assert.equal(report.iAm.unmounted.counts.workerCreated, iamWorkerBaseline)
  }, { reset: false })
  await check('I AM transparent PNG retains RGBA, JPEG uses black, backing composes alpha at every scale', async () => {
    if (await evaluate('!!document.querySelector(`input[type=file]`)')) {
      await click('.back-link')
      await wait('!document.querySelector(`input[type=file]`)')
    }
    await click(iamLink)
    await wait('!!document.querySelector(`input[type=file]`)')
    const source = find('alpha')
    assert.equal(source.metadata.hasAlpha, true)
    assert.deepEqual([source.width, source.height], [4000, 4000])
    await uploadIAm(source)
    await iamDom(true)
    // Keep the original centered clear/backed matrix. ADD upper placement so the
    // right block crosses alpha=0 cells of the existing 4000x4000 source fixture.
    await fillIAmStatement('STILL BLOOMING')
    for (const position of ['center', 'upper']) {
      if ((await iamDom()).position !== position) await editIAm(IAM.position, () => select(IAM.position, JSON.stringify(position)))
      const clearResults = new Map()
      const scenarios = [
        { name: 'clear', backing: false, opacity: 50 },
        { name: 'backed', backing: true, opacity: 50 },
        ...(position === 'upper' ? [
          { name: 'opacity-0', backing: true, opacity: 0 },
          { name: 'opacity-100', backing: true, opacity: 100 },
          { name: 'disabled', backing: false, opacity: 100 },
        ] : []),
      ]
      for (const scenario of scenarios) {
        if ((await iamDom()).backing !== scenario.backing) await editIAm(IAM.backing, () => click(IAM.backing))
        if ((await iamDom()).backingOpacity !== scenario.opacity) await iamRange(IAM.backingOpacity, scenario.opacity === 0 ? 'Home' : 'End')
        assert.equal((await iamDom()).backingOpacity, scenario.opacity)
        const expectedAlpha = scenario.backing ? scenario.opacity / 100 : 0
        closeTo(iamLastPreview.backingAlpha, expectedAlpha, 1 / 255, 'Preview alpha matches opacity/switch')
        for (const scale of [100, 75, 50, 25]) for (const format of ['png', 'jpeg']) {
          await select('.export-settings label:nth-of-type(1) select', scale)
          await select('.export-settings label:nth-of-type(2) select', `image/${format}`)
          const name = `iam-alpha-${position === 'upper' ? 'upper-' : ''}${scenario.name}-${format}`
          // Include scale in every non-native artifact; never diagnose 75% from a 100% file.
          const result = await downloadIAm(source, { scale, format }, scale === 100 ? name : `${name}-${scale}pct`)
          assert.equal(result.verified.alpha.mode, format === 'png' ? 'preserve' : 'black-composite')
          if (format === 'png') {
            assert.ok(result.verified.alpha.transparent > 0 && result.verified.alpha.translucent > 0 && result.verified.alpha.opaque > 0)
            assert.ok(result.comparison.alpha)
            if (position === 'upper') {
              const actualAlpha = result.verified.transparentSource
              assert.ok(actualAlpha.pixels >= 4, 'Alpha proof needs actual fully transparent source pixels inside the right block')
              assert.equal(actualAlpha.minAlpha, Math.round(expectedAlpha * 255), 'PNG minimum alpha must be exactly 0/128/255 on transparent source')
              assert.equal(actualAlpha.maxAlpha, Math.round(expectedAlpha * 255), 'PNG maximum alpha must be exactly 0/128/255 on transparent source')
            }
          } else assert.equal(result.comparison.alpha, null)
          const hashKey = `${scale}-${format}`
          if (scenario.name === 'clear') clearResults.set(hashKey, result)
          else {
            const clear = clearResults.get(hashKey)
            result.backingDifference = await compareIAmBackingReadbacks(clear, result)
            await save() // Both actual files and complete differences survive assertion failure.
            if (expectedAlpha === 0) {
              if (format === 'png') {
                // Retain the original readback oracle AND require exact bytes/raster now
                // that export canvases choose a stable readback path before rendering.
                result.clearEquivalence = await comparePngReadback(clear.exportPath, result.exportPath, {
                  premultiplied: true, alphaMode: scale === 100 ? 'exact' : 'scaled-rounding',
                })
              }
              assert.equal(result.verified.hash, clear.verified.hash,
                `0% and disabled backing must reproduce clear ${format.toUpperCase()} bytes exactly`)
              assert.equal(result.backingDifference.pixels.changed, 0)
              assert.equal(result.backingDifference.pixels.alphaChanged, 0)
            } else {
              assert.notEqual(result.verified.hash, clear.verified.hash, 'Positive opacity must change real pixels')
              assert.ok(result.backingDifference.pixels.substantive > 0 || result.backingDifference.pixels.alphaChanged > 0,
                'Positive opacity must change decoded pixels, not just encoded bytes')
            }
          }
          const interior = result.verified.transparentOrBacking
          assert.ok(interior && interior.alphaMaxError <= 1.5)
        }
      }
    }
    await editIAm(IAM.position, () => select(IAM.position, JSON.stringify('center')))
    await editIAm(IAM.backing, () => click(IAM.backing))
    assert.equal((await iamDom()).backingOpacity, 100, 'Re-enabling preserves opacity')
    await fillIAmStatement('')
    for (const format of ['png', 'jpeg']) {
      await select('.export-settings label:nth-of-type(2) select', `image/${format}`)
      const result = await downloadIAm(source, { scale: 25, format }, `iam-alpha-empty-${format}`)
      assert.equal(result.verified.watermark.geometry.right, null)
      assert.equal(result.verified.watermark.geometry.backingAlpha, 0)
    }
    await iamNetwork('I AM alpha complete')
    await collectProbe()
    assert.deepEqual(report.timings.runtimeErrors, [])
    await click('.back-link')
    await wait('!document.querySelector(`input[type=file]`)')
    const released = await current()
    assert.equal(released.urls, 0)
    assert.equal(released.workers, 0)
    assert.equal(released.bitmaps.length, 0)
    assert.equal(released.canvases.length, 0)
    assert.equal(released.counts.workerCreated, iamWorkerBaseline)
    report.iAm.alphaUnmounted = released
  }, { reset: false })
  await t.test('desktop and 390px screenshots match the actual viewport', async () => {
    activeCheck = 'desktop and 390px screenshots match the actual viewport'
    try {
      // Keep direct navigation OUTSIDE the continuous probe run. CatDesk full-page
      // capture after SPA routing can use host bounds instead of emulated bounds.
      // Each visual starts at a real URL; no reload masks a functional test result.
      for (const narrow of [false, true]) {
        const prefix = narrow ? 'narrow-' : ''
        await action({ action: 'navigate', url: `${base}/` })
        await snapshot(`${prefix}gallery`, true)
        await action({ action: 'navigate', url: `${base}/editor/poetry-of-nature` })
        await snapshot(`${prefix}editor-empty`, true)
        visualEnvironment = await evaluate(`(${installProbe.toString()})()`)
        report.poetryVisualEnvironments ??= []
        report.poetryVisualEnvironments.push({ narrow, ...visualEnvironment })
        await restoreIAmViewport(narrow)
        const source = fixtures.find((fixture) => fixture.category === 'orientation' && fixture.orientation === 6)
        await action({ action: 'upload', selector: 'input[type=file]', files: [source.path] })
        await wait('document.querySelector(`#palette-status`)?.dataset.paletteStatus === `ready` && document.querySelector(`canvas`)?.dataset.paletteColors === document.querySelector(`#palette-status`)?.dataset.paletteColors')
        await exifDom(source)
        assert.equal(await paletteMessage(), '已提取 5 个主色')
        assert.equal(await evaluate('document.querySelectorAll(`[role=alert]`).length'), 0)
        await snapshot(`${prefix}editor-loaded`, true)
        await restoreIAmViewport(narrow)
        await editPoetryExif(source, `${prefix}poetry-exif-edited`)
        await snapshot(`${prefix}editor-exif-edited`, true)
        assert.deepEqual(await probeRecords('runtimeErrors'), [])
        visualEnvironment = null
      }
      await action({ action: 'navigate', url: `${base}/p08-missing` })
      await snapshot('not-found', true)
      // Finish all original Poetry viewport captures before adding I AM visuals.
      for (const narrow of [false, true]) {
        const prefix = narrow ? 'narrow-' : ''
        // Deliberate fresh visual-only probe; never replace the continuous functional
        // run's identity, cursor offsets or accumulated Poetry performance records.
        await action({ action: 'navigate', url: `${base}/editor/i-am-slogan` })
        await wait('document.querySelector(`h1`)?.textContent===`I AM SLOGAN` && !!document.querySelector(`input[type=file]`)')
        visualEnvironment = await evaluate(`(${installProbe.toString()})()`)
        report.iAm.visualEnvironments ??= []
        report.iAm.visualEnvironments.push({ narrow, ...visualEnvironment })
        iamWorkerBaseline = 0
        iamLastPreview = null
        await evaluate('window.__p05.canvasTrace.enabled=true;window.__p05.network.enabled=true;window.__p05.network.since=performance.now()')
        await iamDom(true)
        await snapshot(`${prefix}iam-editor-empty`, true)
        await restoreIAmViewport(narrow)
        const iamSource = find(narrow ? 'portrait' : 'large')
        await uploadIAm(iamSource)
        await iamDom(true)
        await snapshot(`${prefix}iam-editor-loaded`, true)
        await restoreIAmViewport(narrow)
        await downloadIAm(iamSource, {}, narrow ? 'iam-narrow-390' : 'iam-desktop')
        await snapshot(`${prefix}iam-editor-exported`, true)
        await restoreIAmViewport(narrow)
        await uploadIAm(find('alpha'))
        await fillIAmStatement('STILL BLOOMING')
        await editIAm(IAM.position, () => select(IAM.position, JSON.stringify('upper')))
        await editIAm(IAM.backing, () => click(IAM.backing))
        assert.equal((await iamDom()).backingOpacity, 50)
        await snapshot(`${prefix}iam-backing-50`, true)
        await restoreIAmViewport(narrow)
        await iamRange(IAM.backingOpacity, 'Home')
        await snapshot(`${prefix}iam-backing-0`, true)
        await restoreIAmViewport(narrow)
        await iamRange(IAM.backingOpacity, 'End')
        await snapshot(`${prefix}iam-backing-100`, true)
        await restoreIAmViewport(narrow)
        await editIAm(IAM.backing, () => click(IAM.backing))
        await snapshot(`${prefix}iam-backing-disabled`, true)
        await restoreIAmViewport(narrow)
        assert.equal(await evaluate('innerWidth'), narrow ? 390 : 1440)
        assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true)
        await iamNetwork(`${prefix}I AM visual evidence`)
        assert.deepEqual(await probeRecords('runtimeErrors'), [])
        await click('.back-link')
        await wait('!document.querySelector(`input[type=file]`)')
        const released = await current()
        assert.equal(released.urls, 0)
        assert.equal(released.workers, 0)
        assert.equal(released.bitmaps.length, 0)
        assert.equal(released.canvases.length, 0)
        report.iAm.visualEnvironments.at(-1).released = released
        visualEnvironment = null
      }
      report.checks.push({ name: activeCheck, passed: true })
    } catch (error) {
      report.checks.push({ name: activeCheck, passed: false, error: error.stack })
      throw error
    } finally { await save() }
  })
})
