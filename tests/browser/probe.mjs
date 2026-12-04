// Installed only by the acceptance test in the existing CatDesk tab.
// Weak references avoid retaining the very resources whose lifetime is measured.
export function installProbe(runToken) {
  if (window.__p05) throw new Error('Probe already installed')
  const refs = { bitmaps: [], canvases: [] }
  const urls = new Set()
  const workers = new Set()
  const counts = { bitmapCalls: 0, bitmapClosed: 0, bitmapTransferred: 0, workerCreated: 0, workerTerminated: 0 }
  const installedAt = performance.now()
  const token = typeof runToken === 'string' && runToken ? runToken
    : window.crypto?.randomUUID?.() ?? `${performance.timeOrigin}-${installedAt}-${Math.random().toString(36).slice(2)}`
  const timings = { imports: [], edits: [], longTasks: [], spans: [], stages: [{ stage: 'idle', start: installedAt }] }
  const runtimeErrors = []
  const lines = []
  // Opt-in P08 evidence: never retain source images, contexts, request bodies or credentials.
  // Keep this off during Poetry's existing timing/heap measurements.
  const canvasTrace = { enabled: false, operations: [], overflow: false, previewCommit: null }
  const network = { enabled: false, since: 0, requests: [] }
  const canvasIds = new WeakMap()
  let nextCanvasId = 0
  const request = (kind, value) => {
    if (!network.enabled) return
    const url = value instanceof Request ? value.url : String(value)
    network.requests.push({ kind, url, start: performance.now() })
  }
  const fetch = window.fetch
  window.fetch = function (...args) { request('fetch', args[0]); return fetch.apply(this, args) }
  const open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (...args) { request('xhr', args[1]); return open.apply(this, args) }
  const beacon = navigator.sendBeacon
  if (beacon) navigator.sendBeacon = function (...args) { request('beacon', args[0]); return beacon.apply(this, args) }
  for (const name of ['WebSocket', 'EventSource']) {
    if (window[name]) window[name] = new Proxy(window[name], {
      construct(target, args, newTarget) { request(name, args[0]); return Reflect.construct(target, args, newTarget) },
    })
  }
  const recordCanvas = (context, method, args) => {
    if (!canvasTrace.enabled) return
    if (canvasTrace.operations.length >= 128) { canvasTrace.overflow = true; return }
    const canvas = context.canvas
    if (!canvasIds.has(canvas)) canvasIds.set(canvas, ++nextCanvasId)
    const transform = context.getTransform()
    const operation = { method, canvasId: canvasIds.get(canvas), canvas: [canvas.width, canvas.height],
      stage: phase, transform: [transform.a, transform.b, transform.c, transform.d, transform.e, transform.f],
      fill: String(context.fillStyle), stroke: String(context.strokeStyle), lineWidth: context.lineWidth,
      alpha: context.globalAlpha, composite: context.globalCompositeOperation,
      args: method === 'drawImage' ? args.slice(1) : args.slice() }
    if (method === 'drawImage') operation.source = [args[0].width ?? args[0].naturalWidth, args[0].height ?? args[0].naturalHeight]
    if (method === 'fillText') {
      const metrics = context.measureText(args[0])
      Object.assign(operation, { font: context.font, align: context.textAlign, baseline: context.textBaseline,
        metrics: { width: metrics.width, left: metrics.actualBoundingBoxLeft, right: metrics.actualBoundingBoxRight,
          ascent: metrics.actualBoundingBoxAscent, descent: metrics.actualBoundingBoxDescent } })
    }
    canvasTrace.operations.push(operation)
  }
  let pendingImport = null
  let pendingEdit = null
  let phase = 'idle'
  // Stages are outer UI phases, not async-local context. A span captures its invocation phase.
  // Return the previous phase so explicit test evidence can restore it in a finally block.
  const stage = (name) => {
    if (typeof name !== 'string' || !name || name.length > 80) throw new TypeError('Stage must be a nonempty string of at most 80 characters')
    const previous = phase
    if (name !== phase) {
      timings.stages.push({ stage: name, start: performance.now() })
      phase = name
    }
    return previous
  }
  const beginSpan = (kind) => ({ kind, stage: phase, start: performance.now() })
  const finishSpan = (span, end, detail) => {
    timings.spans.push({ ...span, duration: end - span.start, detail })
  }
  // Only this window's realm is instrumented, not worker internals. All times use performance.now().
  // Promise observers close over scalar metadata only, never the source, receiver or argument list.
  // Wall time ends at the settlement observer, includes queueing, and is NOT main-thread CPU time.
  const observePromise = (promise, span, syncMs, bitmap) => promise.then((value) => {
    finishSpan(span, performance.now(), { syncMs, outcome: 'fulfilled' })
    if (bitmap) refs.bitmaps.push(new WeakRef(value))
    return value
  }, (reason) => {
    finishSpan(span, performance.now(), { syncMs, outcome: 'rejected' })
    throw reason
  })
  const measurePromise = (kind, method, receiver, args, bitmap = false) => {
    const span = beginSpan(kind)
    let promise
    try { promise = method.apply(receiver, args) }
    catch (reason) {
      const end = performance.now()
      finishSpan(span, end, { syncMs: end - span.start, outcome: 'threw' })
      throw reason
    }
    const syncMs = performance.now() - span.start
    return observePromise(promise, span, syncMs, bitmap)
  }
  // Do not retain Error/Promise/Event objects, which can indirectly retain canvases or bitmaps.
  const errorText = (value, limit = 500) => {
    try {
      if (typeof value === 'string') return value.slice(0, limit)
      if (value == null || ['number', 'boolean', 'bigint', 'symbol'].includes(typeof value)) return String(value).slice(0, limit)
      if (value instanceof Error) return String(value.message).slice(0, limit)
    } catch { /* A hostile rejection reason must not break the error listener. */ }
    return '[non-primitive error/rejection reason]'
  }
  const errorStack = (value) => {
    try { return value instanceof Error && typeof value.stack === 'string' ? value.stack.slice(0, 1500) : undefined }
    catch { return undefined }
  }
  window.addEventListener('error', (event) => {
    runtimeErrors.push({ kind: 'error', stage: phase, start: performance.now(), message: errorText(event.message),
      filename: errorText(event.filename), line: event.lineno, column: event.colno, stack: errorStack(event.error) })
  })
  window.addEventListener('unhandledrejection', (event) => {
    runtimeErrors.push({ kind: 'unhandledrejection', stage: phase, start: performance.now(),
      message: errorText(event.reason), stack: errorStack(event.reason) })
  })
  const native = {
    bitmap: window.createImageBitmap, offscreen: window.OffscreenCanvas, worker: window.Worker, image: window.Image,
    createURL: URL.createObjectURL, revokeURL: URL.revokeObjectURL,
  }
  // Opt-in per-action identity. Hash the actual emitted Blob, not a guessed
  // filename or receipt; never retain Blob/ArrayBuffer objects after settlement.
  let downloadCapture = null
  URL.createObjectURL = function (...args) {
    const url = native.createURL.apply(this, args)
    urls.add(url)
    const blob = args[0], capture = downloadCapture
    if (capture && blob instanceof Blob && !(blob instanceof File) && /^image\/(jpeg|png)$/u.test(blob.type)) {
      const record = { id: capture.id, url, size: blob.size, format: blob.type, filename: null }
      capture.records.push(record)
      capture.pending.push(blob.arrayBuffer().then((bytes) => crypto.subtle.digest('SHA-256', bytes))
        .then((digest) => { record.hash = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('') })
        .catch((error) => { record.error = String(error) }))
    }
    return url
  }
  const anchorClick = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function (...args) {
    const record = downloadCapture?.records.find((entry) => entry.url === this.href)
    if (record && this.download) {
      if (record.filename !== null) record.error = 'Repeated download click for one Blob'
      record.filename = this.download
    }
    return anchorClick.apply(this, args)
  }
  URL.revokeObjectURL = function (url) { urls.delete(url); return native.revokeURL.call(this, url) }
  if (native.bitmap) {
    window.createImageBitmap = function (...args) {
      counts.bitmapCalls++
      return measurePromise('createImageBitmap', native.bitmap, this, args, true)
    }
    const close = ImageBitmap.prototype.close
    // Count every main-thread close() call, including repeats; worker closes are not observed.
    ImageBitmap.prototype.close = function () { counts.bitmapClosed++; return close.call(this) }
  }
  // Observe detached new Image() instances without touching src/srcset setters or onload/onerror.
  // The wall interval starts at construction, NOT src assignment: it can include pre-src delay,
  // fetching, decoding and event queueing. Reusing an image after its first event is not measured.
  const imageListener = (span, syncMs) => function onImageComplete(event) {
    if (!event.isTrusted) return
    const end = performance.now()
    this.removeEventListener('load', onImageComplete)
    this.removeEventListener('error', onImageComplete)
    finishSpan(span, end, { syncMs, outcome: event.type, boundary: 'construction-to-first-load-or-error' })
  }
  if (native.image) window.Image = new Proxy(native.image, {
    construct(target, args, newTarget) {
      const span = beginSpan('HTMLImageElement.load')
      let image
      try { image = Reflect.construct(target, args, newTarget) }
      catch (reason) {
        const end = performance.now()
        finishSpan(span, end, { syncMs: end - span.start, outcome: 'threw', boundary: 'constructor' })
        throw reason
      }
      // The listener closes over scalars only, not image/args; no external image registry is kept.
      const listener = imageListener(span, performance.now() - span.start)
      image.addEventListener('load', listener)
      image.addEventListener('error', listener)
      return image
    },
  })
  const create = document.createElement.bind(document)
  document.createElement = function (...args) {
    const element = create(...args)
    if (element instanceof HTMLCanvasElement) refs.canvases.push(new WeakRef(element))
    return element
  }
  if (native.offscreen) window.OffscreenCanvas = class extends native.offscreen {
    constructor(...args) { super(...args); refs.canvases.push(new WeakRef(this)) }
  }
  if (native.worker) window.Worker = class extends native.worker {
    constructor(...args) { super(...args); workers.add(this); counts.workerCreated++ }
    postMessage(...args) {
      const transfer = Array.isArray(args[1]) ? args[1] : args[1]?.transfer ?? []
      const result = super.postMessage(...args)
      // A thrown postMessage has not successfully transferred ownership; do not count it.
      for (const item of transfer) {
        if (typeof ImageBitmap !== 'undefined' && item instanceof ImageBitmap) counts.bitmapTransferred++
      }
      return result
    }
    terminate() { if (workers.delete(this)) counts.workerTerminated++; return super.terminate() }
  }
  if (native.offscreen?.prototype.convertToBlob) {
    const encode = native.offscreen.prototype.convertToBlob
    native.offscreen.prototype.convertToBlob = function (...args) {
      return measurePromise('OffscreenCanvas.convertToBlob', encode, this, args)
    }
  }
  // Construct callbacks outside the native wrapper's scope: do not capture its canvas or args.
  const blobCallback = (span, detail, callback) => function (...args) {
    finishSpan(span, performance.now(), { ...detail, outcome: args[0] === null ? 'null' : 'fulfilled' })
    // Time ends before the application's callback. Preserve callback this, arguments and throws.
    return callback.apply(this, args)
  }
  const toBlob = HTMLCanvasElement.prototype.toBlob
  HTMLCanvasElement.prototype.toBlob = function (...args) {
    const span = { kind: 'HTMLCanvasElement.toBlob', stage: phase, start: 0 }
    const detail = {}
    // Invalid callbacks go to the native implementation unchanged for native validation/errors.
    if (typeof args[0] === 'function') args[0] = blobCallback(span, detail, args[0])
    let outcome = 'pending'
    span.start = performance.now()
    try { return toBlob.apply(this, args) }
    catch (reason) { outcome = 'threw'; throw reason }
    finally {
      const end = performance.now()
      detail.syncMs = end - span.start
      if (outcome === 'threw') finishSpan(span, end, { ...detail, outcome })
    }
  }
  const toDataURL = HTMLCanvasElement.prototype.toDataURL
  HTMLCanvasElement.prototype.toDataURL = function (...args) {
    // This test's PNG capture is evidence work, not product export; restore the outer phase.
    const previous = stage('test-evidence')
    const span = beginSpan('HTMLCanvasElement.toDataURL')
    let outcome = 'returned'
    try { return toDataURL.apply(this, args) }
    catch (reason) { outcome = 'threw'; throw reason }
    finally {
      finishSpan(span, performance.now(), { outcome })
      stage(previous)
    }
  }
  // Keep stable instrumented APIs: a previous fallback may temporarily remove them from window.
  // Prototype wrappers also survive the existing save/override/restore failure injections.
  const wrapped = { bitmap: window.createImageBitmap, offscreen: window.OffscreenCanvas, worker: window.Worker }
  for (const [name, context] of [['CanvasRenderingContext2D', window.CanvasRenderingContext2D],
    ['OffscreenCanvasRenderingContext2D', window.OffscreenCanvasRenderingContext2D]]) {
    if (!context) continue
    for (const nameOfMethod of ['drawImage', 'fillRect', 'getImageData', 'fillText', 'strokeRect']) {
      const method = context.prototype[nameOfMethod]
      context.prototype[nameOfMethod] = function (...args) {
        // Keep text evidence in this single wrapper, outside the native-call timing boundary.
        if (nameOfMethod === 'fillText') {
          const [text, x, y] = args
          lines.push({ text, x, y, canvas: [this.canvas.width, this.canvas.height] })
          if (lines.length > 240) lines.shift()
        }
        recordCanvas(this, nameOfMethod, args)
        // The extra rectangle hook must not change Poetry's recorded span set.
        if (nameOfMethod === 'strokeRect' && !canvasTrace.enabled) return method.apply(this, args)
        const span = beginSpan(`${name}.${nameOfMethod}`)
        let outcome = 'returned'
        try { return method.apply(this, args) }
        catch (reason) { outcome = 'threw'; throw reason }
        finally {
          const end = performance.now()
          // Native synchronous call only; getImageData may force deferred rasterization/readback.
          // No general GPU/compositing-completion claim. Keep all throws, even below the threshold.
          if (end - span.start > 0.1 || outcome === 'threw') finishSpan(span, end, { outcome })
        }
      }
    }
  }
  const startImport = (event) => {
    const files = event.type === 'drop' ? event.dataTransfer?.files : event.target.files
    if (files?.length) {
      stage('product-import')
      pendingImport = { name: files[0].name, source: event.type, start: performance.now(),
        renderSequenceBefore: document.querySelector('canvas[data-render-sequence]')?.dataset.renderSequence ?? null }
    }
  }
  document.addEventListener('change', startImport, true)
  document.addEventListener('drop', startImport, true)
  document.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('.export-button') : null
    if (button && !button.disabled) stage('product-export')
  }, true)
  const startEdit = (event) => {
    const target = event.target
    if (!(target instanceof HTMLInputElement && target.type === 'file')) stage('product-edit')
    if ((target instanceof HTMLInputElement && target.type === 'text')
      || (canvasTrace.enabled && target instanceof Element && target.closest('.editor-fields')
        && (target instanceof HTMLInputElement || target instanceof HTMLSelectElement))) {
      pendingEdit = { value: target.value, start: performance.now(), bitmapCalls: counts.bitmapCalls,
        workerCreated: counts.workerCreated,
        paletteJobBefore: document.querySelector('#palette-status')?.dataset.paletteJob ?? null,
        renderSequenceBefore: document.querySelector('canvas[data-render-sequence]')?.dataset.renderSequence ?? null }
    }
  }
  document.addEventListener('input', startEdit, true)
  // Some browsers emit only change for select; do not double-start text edits.
  document.addEventListener('change', (event) => {
    if (canvasTrace.enabled && event.target instanceof HTMLSelectElement) startEdit(event)
  }, true)
  document.addEventListener('blur', (event) => {
    if (canvasTrace.enabled && event.target instanceof HTMLInputElement && event.target.id === 'editor-text-statement'
      && event.target.value !== event.target.value.trim()) startEdit(event)
  }, true)
  new MutationObserver((mutations) => {
    const canvas = document.querySelector('canvas[data-render-sequence]')
    const renderSequenceAfter = canvas?.dataset.renderSequence
    if (!renderSequenceAfter || !mutations.some((mutation) => mutation.target === canvas && mutation.attributeName === 'data-render-sequence')) return
    if (canvasTrace.enabled) canvasTrace.previewCommit = { sequence: renderSequenceAfter, at: performance.now() }
    // First frame means change/drop to a new preview's DOM commit, not paint or display compositing completion.
    if (pendingImport && renderSequenceAfter !== pendingImport.renderSequenceBefore
      && document.querySelector('.photo-info')?.textContent.includes(pendingImport.name)) {
      timings.imports.push({ ...pendingImport, elapsed: performance.now() - pendingImport.start,
        renderSequenceAfter, ...canvas.dataset })
      pendingImport = null
    }
    // Measure input to the new render-sequence DOM commit observed here, not browser paint.
    if (pendingEdit && renderSequenceAfter !== pendingEdit.renderSequenceBefore) {
      timings.edits.push({ ...pendingEdit, elapsed: performance.now() - pendingEdit.start,
        bitmapDelta: counts.bitmapCalls - pendingEdit.bitmapCalls,
        workerDelta: counts.workerCreated - pendingEdit.workerCreated,
        paletteJobAfter: document.querySelector('#palette-status')?.dataset.paletteJob ?? null,
        renderSequenceAfter, ...canvas.dataset })
      pendingEdit = null
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-render-sequence'] })
  const recordLongTasks = (entries) => {
    // Delivery can be delayed across phase changes: never attach the callback's current phase.
    for (const entry of entries) timings.longTasks.push({ start: entry.startTime, duration: entry.duration })
  }
  let longTaskObserver = null
  if (window.PerformanceObserver?.supportedEntryTypes.includes('longtask')) {
    longTaskObserver = new PerformanceObserver((list) => recordLongTasks(list.getEntries()))
    longTaskObserver.observe({ type: 'longtask' })
  }
  const drainLongTasks = () => { if (longTaskObserver) recordLongTasks(longTaskObserver.takeRecords()) }
  const overlapMs = (start, end, otherStart, otherEnd) => Math.max(0, Math.min(end, otherEnd) - Math.max(start, otherStart))
  const pageLimit = (limit = 20) => {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Limit must be a positive integer')
    return Math.min(limit, 20)
  }
  const pageCursor = (cursor, total) => {
    if (!Number.isInteger(cursor) || cursor < 0 || cursor > total) throw new RangeError('Cursor is outside this run; check runToken')
    return cursor
  }
  // Resolve lazily: a promise's span can finish AFTER the LongTask observer has delivered.
  // These are temporal associations, not proof that async wall time consumed main-thread CPU.
  const longTask = (index, { spanCursor = 0, stageCursor = 0, limit = 20 } = {}) => {
    drainLongTasks()
    const task = timings.longTasks[index]
    if (!Number.isInteger(index) || !task) throw new RangeError('Unknown LongTask index')
    limit = pageLimit(limit)
    const end = task.start + task.duration
    const overlaps = (records, cursor, match) => {
      const total = records.length
      let nextCursor = pageCursor(cursor, total)
      const matches = []
      while (nextCursor < total && matches.length < limit) {
        const index = nextCursor++
        const result = match(records[index], index)
        if (result) matches.push({ index, ...result })
      }
      return { matches, nextCursor, total, hasMore: nextCursor < total }
    }
    return { runToken: token, index, ...task,
      stages: overlaps(timings.stages, stageCursor, (entry, index) => {
        const overlap = overlapMs(task.start, end, entry.start, timings.stages[index + 1]?.start ?? Infinity)
        return overlap > 0 ? { stage: entry.stage, overlapMs: overlap } : null
      }),
      spans: overlaps(timings.spans, spanCursor, (entry) => {
        const overlap = overlapMs(task.start, end, entry.start, entry.start + entry.duration)
        return overlap > 0 ? { overlapMs: overlap,
          syncOverlapMs: overlapMs(task.start, end, entry.start, entry.start + (entry.detail?.syncMs ?? entry.duration)) } : null
      }),
    }
  }
  const records = { ...timings, runtimeErrors }
  // Cursors are zero-based append offsets, NOT start-time order (async spans append on settlement).
  // Reset every cursor to zero after a successful drain; indices are local to each archived batch.
  // Full arrays remain available; bounded pages let the caller avoid the CLI's 64 KiB response cap.
  const read = (kind, { cursor = 0, limit = 20 } = {}) => {
    if (!Object.hasOwn(records, kind)) throw new RangeError('Unknown probe record kind')
    if (kind === 'longTasks') drainLongTasks()
    const list = records[kind]
    cursor = pageCursor(cursor, list.length)
    const nextCursor = Math.min(list.length, cursor + pageLimit(limit))
    return { runToken: token, kind, cursor, nextCursor, total: list.length, hasMore: nextCursor < list.length,
      records: list.slice(cursor, nextCursor) }
  }
  // The caller must archive every record kind (including stages/errors) before acknowledging totals.
  // No partial clear: observer records arriving since the last read also invalidate the acknowledgement.
  const drain = (expectedTotals) => {
    drainLongTasks()
    if (!expectedTotals || typeof expectedTotals !== 'object' || Array.isArray(expectedTotals)) {
      throw new TypeError('drain requires expectedTotals for every record kind')
    }
    const released = Object.fromEntries(Object.entries(records).map(([kind, list]) => [kind, list.length]))
    if (Object.keys(expectedTotals).length !== Object.keys(released).length
      || Object.entries(released).some(([kind, total]) => !Object.hasOwn(expectedTotals, kind) || expectedTotals[kind] !== total)) {
      throw new Error(`Probe totals changed or incomplete; archive all records before draining. Current totals: ${JSON.stringify(released)}`)
    }
    const anchor = { stage: phase, start: performance.now() }
    // Preserve array identity: timings, runtimeErrors and records share these arrays.
    for (const list of Object.values(records)) list.length = 0
    timings.stages.push({ ...anchor })
    // Do not touch pending imports/edits or async span closures: later completions append with their
    // original start and stage. Join archived histories at anchor for cross-batch time attribution.
    // released.stages counts the archived history removed, before inserting this continuation anchor.
    return { runToken: token, released, anchor }
  }
  const ping = () => ({ runToken: token, timeOrigin: performance.timeOrigin, installedAt, now: performance.now(), stage: phase })
  const live = (list) => {
    const objects = list.map((ref) => ref.deref()).filter(Boolean)
    list.splice(0, list.length, ...objects.map((object) => new WeakRef(object)))
    return objects.filter((object) => object.width > 0 && object.height > 0).map((object) => [object.width, object.height])
  }
  window.__p05 = {
    counts, timings, lines, runtimeErrors, runToken: token, stage, ping, read, drain, longTask, canvasTrace, network,
    beginDownload(id) {
      if (downloadCapture || typeof id !== 'string' || !id) throw new Error('Invalid/overlapping download capture')
      downloadCapture = { id, records: [], pending: [] }
    },
    async finishDownload() {
      const capture = downloadCapture
      if (!capture) throw new Error('No armed download capture')
      try { await Promise.all(capture.pending); return capture.records }
      finally { downloadCapture = null }
    },
    readCanvas({ cursor = 0, limit = 20 } = {}) {
      const list = canvasTrace.operations
      cursor = pageCursor(cursor, list.length)
      const nextCursor = Math.min(list.length, cursor + pageLimit(limit))
      return { runToken: token, operations: list.slice(cursor, nextCursor), nextCursor,
        hasMore: nextCursor < list.length, overflow: canvasTrace.overflow }
    },
    networkReport() {
      return { requests: network.requests.slice(), resources: performance.getEntriesByType('resource')
        .filter((entry) => entry.startTime >= network.since)
        .map((entry) => ({ url: entry.name, kind: entry.initiatorType, start: entry.startTime })) }
    },
    report({ cursors = {} } = {}) {
      drainLongTasks()
      const limits = { spans: 20, stages: 20, longTasks: 20, runtimeErrors: 5 }
      const pages = Object.fromEntries(Object.entries(limits).map(([kind, limit]) =>
        [kind, read(kind, { cursor: cursors[kind] ?? Math.max(0, records[kind].length - limit), limit })]))
      return { ...ping(), counts: { ...counts }, urls: urls.size, workers: workers.size,
        bitmaps: live(refs.bitmaps), canvases: live(refs.canvases),
        heap: performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize } : null,
        photo: { ...document.querySelector('[data-decode-path]')?.dataset },
        preview: { ...document.querySelector('canvas[data-render-sequence]')?.dataset },
        palette: { ...document.querySelector('#palette-status')?.dataset },
        receipt: { ...document.querySelector('.export-receipt')?.dataset },
        info: document.querySelector('.photo-info')?.textContent,
        errors: [...document.querySelectorAll('[role=alert]')].map((element) => element.textContent),
        lastImport: timings.imports.at(-1), lastEdit: timings.edits.at(-1),
        spans: pages.spans.records, stages: pages.stages.records, runtimeErrors: pages.runtimeErrors.records,
        // At most two links per axis/task here; longTask(index, cursors) pages the complete links.
        longTasks: pages.longTasks.records.map((task, offset) => ({ ...task, index: pages.longTasks.cursor + offset,
          attribution: longTask(pages.longTasks.cursor + offset, { limit: 2 }) })),
        cursors: Object.fromEntries(Object.entries(pages).map(([kind, page]) => [kind, page.nextCursor])),
        totals: Object.fromEntries(Object.entries(records).map(([kind, list]) => [kind, list.length])),
        recordPages: Object.fromEntries(Object.entries(pages).map(([kind, { cursor, nextCursor, total, hasMore }]) =>
          [kind, { cursor, nextCursor, total, hasMore }])),
      }
    },
    fallback(mode) {
      window.OffscreenCanvas = mode === 'no-offscreen' || mode === 'no-apis' ? undefined : wrapped.offscreen
      window.Worker = mode === 'no-worker' || mode === 'no-apis' ? undefined : wrapped.worker
      window.createImageBitmap = wrapped.bitmap
      if (mode === 'no-apis') window.createImageBitmap = undefined
      else if (wrapped.bitmap && mode === 'resize-rejects') {
        window.createImageBitmap = function (source, options) {
          return options?.resizeWidth ? Promise.reject(new Error('Injected missing resize options')) : wrapped.bitmap.call(this, source, options)
        }
      } else if (wrapped.bitmap && mode === 'resize-ignored') {
        window.createImageBitmap = function (source) { return wrapped.bitmap.call(this, source) }
      }
    },
  }
  return { ...ping(), ua: navigator.userAgent, platform: navigator.platform, viewport: [innerWidth, innerHeight],
    dpr: devicePixelRatio, hardwareConcurrency: navigator.hardwareConcurrency,
    capabilities: { createImageBitmap: !!native.bitmap, OffscreenCanvas: !!native.offscreen, Worker: !!native.worker },
    assets: [...document.scripts].map((script) => script.src).filter(Boolean) }
}
