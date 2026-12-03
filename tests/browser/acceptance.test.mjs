import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile, readdir, copyFile, rm, stat, rename } from 'node:fs/promises'
import { tmpdir, homedir, platform, arch, cpus, totalmem } from 'node:os'
import { resolve, join, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createFixtures, verifyExport, comparePreviewToExport } from './fixtures.mjs'
import { installProbe } from './probe.mjs'
import { collectUiMicrocopyViolations, uiMicrocopyRules } from '../assertions/ui-microcopy.ts'

// No browser launch, CDP attachment, OS screenshot, activation or security changes.
// This suite talks ONLY to the existing CatDesk integrated tab through its CLI.
const exec = promisify(execFile)
const base = (process.env.ACCEPTANCE_URL ?? 'http://127.0.0.1:5173').replace(/\/+$/u, '')
const galleryPath = new URL(`${base}/`).pathname
const editorLink = `a[href="${galleryPath}editor/poetry-of-nature"]`
const EXIF_KEYS = ['photographedAt', 'equipment', 'focalLength', 'aperture', 'shutterSpeed', 'iso']
const run = process.env.ACCEPTANCE_RUN ?? 'development'
assert.match(run, /^[a-z0-9-]+$/u)
const phase = process.env.ACCEPTANCE_PHASE ?? 'P07'
assert.match(phase, /^P\d{2}$/u)
const evidence = resolve(`coordination/${phase.toLowerCase()}-evidence`, run)
const downloads = process.env.ACCEPTANCE_DOWNLOADS ?? join(homedir(), 'Downloads')
const report = { phase, base, run, started: new Date().toISOString(), checks: [], commands: [], samples: [], cycles: [], imports: [], health: [], screenshots: [], uiChecks: [] }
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
  assert.deepEqual(violations, [], `P07 UI microcopy regression: ${label}`)
}
async function paletteMessage() {
  return evaluate('document.querySelector(`.palette-settings [role=status]`)?.textContent ?? null')
}
async function verifyGalleryCover(label) {
  await wait('Array.from(document.querySelectorAll(`.style-sample`)).every(img => img.complete && img.naturalWidth > 0)')
  const cards = await evaluate(`Array.from(document.querySelectorAll('.style-card'), card => {
    const img = card.querySelector('img'), box = img.getBoundingClientRect(), frame = img.closest('figure').getBoundingClientRect();
    return { title:card.querySelector('h2').textContent, src:img.currentSrc,
      width:img.naturalWidth, height:img.naturalHeight, fit:getComputedStyle(img).objectFit,
      declared:[img.getAttribute('width'),img.getAttribute('height')],
      box:{x:box.x,y:box.y,width:box.width,height:box.height},
      frame:{x:frame.x,y:frame.y,width:frame.width,height:frame.height} };
  })`)
  assert.ok(cards.length > 0)
  for (const card of cards) {
    assert.ok(card.width > 0 && card.height > 0, `Unloaded card: ${card.title}`)
    assert.notEqual(card.fit, 'cover', `Cropped card: ${card.title}`)
    assert.ok(Math.abs(card.box.width / card.box.height - card.width / card.height) < 0.002, `Distorted card: ${card.title}`)
    assert.ok(card.box.x >= card.frame.x && card.box.y >= card.frame.y - 3)
    assert.ok(card.box.x + card.box.width <= card.frame.x + card.frame.width + 1)
    assert.ok(card.box.y + card.box.height <= card.frame.y + card.frame.height + 1)
  }
  const poetry = cards.find(card => card.title === 'POETRY OF NATURE')
  assert.ok(poetry)
  assert.match(poetry.src, /\/cover(?:-[\w-]+)?\.webp$/u)
  assert.deepEqual([poetry.width, poetry.height], [1447, 2570])
  assert.deepEqual(poetry.declared, ['1447', '2570'])
  assert.equal(poetry.fit, 'contain')
  const delivered = await evaluate(`(async()=>{const r=await fetch(${JSON.stringify(poetry.src)});const b=await r.arrayBuffer();return {status:r.status,type:r.headers.get('content-type'),bytes:b.byteLength,sha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),v=>v.toString(16).padStart(2,'0')).join('')}})()`)
  assert.equal(delivered.status, 200)
  assert.match(delivered.type, /^image\/webp/u)
  const approved = await readFile(new URL('../../src/styles/poetry-of-nature/cover.webp', import.meta.url))
  assert.equal(delivered.bytes, approved.length)
  assert.equal(delivered.sha256, createHash('sha256').update(approved).digest('hex'))
  report.coverChecks ??= []
  report.coverChecks.push({ label, cards, delivered })
  await save()
}
async function verifyEditorCover() {
  await wait('!!document.querySelector(`.summary-preview img`)?.complete && document.querySelector(`.summary-preview img`)?.naturalWidth > 0')
  const image = await evaluate(`(()=>{const img=document.querySelector('.summary-preview img'),r=img.getBoundingClientRect();return {width:img.naturalWidth,height:img.naturalHeight,ratio:r.width/r.height,fit:getComputedStyle(img).objectFit,src:img.currentSrc}})()`)
  assert.deepEqual([image.width, image.height], [1447, 2570])
  assert.ok(Math.abs(image.ratio - image.width / image.height) < 0.002)
  assert.notEqual(image.fit, 'cover')
  assert.match(image.src, /\/cover(?:-[\w-]+)?\.webp$/u)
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
    regions:[...document.querySelectorAll('.style-card,.photo-workspace,.editor-summary,.editor-field,.button')].map(e=>{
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
    if (!value.url.startsWith(base + '/') || value.ping?.runToken !== report.environment.runToken || value.ping?.timeOrigin !== report.environment.timeOrigin) {
      disconnected = { error: 'Integrated tab identity or probe changed externally', check: activeCheck, value, lastState, classification: 'Session identity lost; no product root cause established.' }
      report.disconnection = disconnected
      await save()
      throw new Error(disconnected.error)
    }
  }
  await save()
}
async function probeRecords(kind) {
  const records = []
  let cursor = 0
  for (;;) {
    const page = await evaluate(`window.__p05.read(${JSON.stringify(kind)}, {cursor:${cursor},limit:20})`)
    assert.equal(page.runToken, report.environment.runToken)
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
        assert.equal(page.runToken, report.environment.runToken)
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
async function exifDom(source) {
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
    assert.equal(input.readOnly, true, `${key} must be readOnly`)
    assert.equal(input.disabled, false, `${key} must remain accessible/copyable`)
    assert.ok(input.label && input.tabIndex >= 0)
    assert.equal(input.describedBy, null, `${key} must not retain an instructional description`)
    assert.equal(input.value, source.exifContent[key], `${key} differs from the actual source EXIF`)
    assert.equal(input.placeholder, '未记录')
  }
  return controls
}
async function canvasText(source, title, dimensions) {
  const lines = await evaluate('window.__p05.lines')
  // The title is drawn as a whole; the tracked timestamp is drawn grapheme by
  // grapheme. Join the final frame, not text from earlier imports or edits.
  const index = lines.findLastIndex((line) => line.text === title.toUpperCase())
  assert.ok(index >= 0, 'Missing uppercase Canvas title')
  const frame = lines.slice(index)
  assert.ok(frame.every((line) => line.canvas.join('x') === dimensions), 'Text was not drawn at the expected canvas size')
  const content = source.exifContent
  const expected = title.toUpperCase() + `PHOTOGRAPHED IN : ${content.photographedAt || 'YYYY.MM.DD HH:mm:ss'}`
    + content.equipment + ['focalLength', 'aperture', 'shutterSpeed', 'iso'].map((key) => content[key]).filter(Boolean).join('\u2002\u2002\u2002')
  assert.equal(frame.map((line) => line.text).join(''), expected, 'Canvas text differs from source EXIF')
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
async function download(source, options = {}, retain = false) {
  await health(`download: ${source.name}`)
  const before = new Set(await readdir(downloads))
  const controls = await exifDom(source)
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
  const text = await canvasText(source, controls[0].value, state.receipt.exportCanvas)
  const item = { name: source.name, options, receipt: state.receipt, verified, rawExif: source.rawExif, controls, text, path: retain ? path : null }
  report.samples.push(item)
  await save()
  if (retain && verified.size < 300_000) await copyFile(path, join(evidence, `${sequence}-${expected}`))
  return { path, state, verified }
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

await test('P07 actual integrated-browser acceptance', { timeout: 1_800_000 }, async (t) => {
  // Preserve the ENTIRE previous run, including screenshots and downloads, not just JSON.
  const archive = `${evidence}-before-${Date.now()}`
  try { await rename(evidence, archive); report.previousEvidence = archive }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  await mkdir(evidence, { recursive: true })
  await copyFile(new URL('../../src/styles/poetry-of-nature/cover.webp', import.meta.url), join(evidence, 'final-cover.webp'))
  report.testIdentity = Object.fromEntries(await Promise.all(['acceptance.test.mjs', 'probe.mjs', 'fixtures.mjs', '../assertions/ui-microcopy.ts'].map(async (name) =>
    [name, createHash('sha256').update(await readFile(new URL(name, import.meta.url))).digest('hex')])))
  fixtureRoot = await mkdtemp(join(tmpdir(), 'watermark-p07-sources-'))
  artifacts = await mkdtemp(join(tmpdir(), `watermark-p07-${run}-exports-`))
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
  async function check(name, fn) {
    await t.test(name, async () => {
      try {
        activeCheck = name
        await health(`check: ${name}`)
        if (report.environment) { assert.equal(await evaluate('!!window.__p05'), true, 'Existing integrated tab/probe was lost'); await resetOptions() }
        await fn()
        await noUiHints(`check complete: ${name}`)
        report.checks.push({ name, passed: true })
      }
      catch (error) { report.checks.push({ name, passed: false, error: error.stack }); throw error }
      finally { await save() }
    })
  }
  const find = (category) => fixtures.find((fixture) => fixture.category === category)
  await check('homepage, keyboard entry, EXIF read-only values, title edits, palette and download', async () => {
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
    await action({ action: 'navigate', url: `${base}/p07-missing` })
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
    // Both absent and populated EXIF remain focusable, selectable and immutable.
    for (const candidate of [missing, source]) {
      await upload(candidate)
      await snapshot(candidate === missing ? 'editor-no-exif' : 'editor-exif')
      const before = await current()
      for (const key of EXIF_KEYS) {
        const selector = `#editor-text-${key}`
        await click(selector)
        await action({ action: 'press', key: 'X' })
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
    // Preserve seven timed editing samples; only title is editable under P07.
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
        const source = fixtures.find((fixture) => fixture.category === 'orientation' && fixture.orientation === 6)
        await action({ action: 'upload', selector: 'input[type=file]', files: [source.path] })
        await wait('document.querySelector(`#palette-status`)?.dataset.paletteStatus === `ready` && document.querySelector(`canvas`)?.dataset.paletteColors === document.querySelector(`#palette-status`)?.dataset.paletteColors')
        await exifDom(source)
        assert.equal(await paletteMessage(), '已提取 5 个主色')
        assert.equal(await evaluate('document.querySelectorAll(`[role=alert]`).length'), 0)
        await snapshot(`${prefix}editor-loaded`, true)
      }
      await action({ action: 'navigate', url: `${base}/p07-missing` })
      await snapshot('not-found', true)
      report.checks.push({ name: activeCheck, passed: true })
    } catch (error) {
      report.checks.push({ name: activeCheck, passed: false, error: error.stack })
      throw error
    } finally { await save() }
  })
})
