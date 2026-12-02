import { useEffect, useRef, useState } from 'react'
import type { LoadedPhoto } from '../image/decode'
import type { PaletteCount } from './extractor'
import { extractPhotoPalette } from './photo-palette'
import type { PhotoPaletteResult } from './photo-palette'

export interface PhotoPaletteState {
  readonly status: 'idle' | 'extracting' | 'ready' | 'fallback'
  readonly colors: readonly string[]
  readonly count: PaletteCount | null
  readonly job: number
  readonly mode: PhotoPaletteResult['mode'] | 'fallback' | null
  readonly computeMs: number | null
  readonly totalMs: number | null
  readonly sample: PhotoPaletteResult['sample'] | null
  readonly error: string | null
}

const EMPTY_COLORS: readonly string[] = Object.freeze([])

/** A null count disables extraction. The editor retains ownership of photo resources. */
export function usePhotoPalette(photo: LoadedPhoto | null, count: PaletteCount | null): PhotoPaletteState {
  const version = useRef(0)
  const [state, setState] = useState<PhotoPaletteState>({
    status: 'idle', colors: EMPTY_COLORS, count, job: 0,
    mode: null, computeMs: null, totalMs: null, sample: null, error: null,
  })

  useEffect(() => {
    const controller = new AbortController()
    const job = ++version.current
    const current = () => !controller.signal.aborted && version.current === job
    setState((previous) => ({
      status: photo && count !== null ? 'extracting' : 'idle', colors: photo && count !== null ? previous.colors : EMPTY_COLORS,
      count, job, mode: null, computeMs: null, totalMs: null, sample: null, error: null,
    }))

    if (photo && count !== null) {
      const source = photo
      const requestedCount = count
      const started = performance.now()
      async function extract() {
        try {
          const result = await extractPhotoPalette(source, requestedCount, controller.signal)
          if (!current()) return
          setState({
            status: 'ready', colors: result.colors, count, job, mode: result.mode,
            computeMs: result.computeMs, totalMs: result.totalMs, sample: result.sample, error: null,
          })
        } catch (reason: unknown) {
          if (!current()) return
          // A failed new photo must never inherit another photo's successful colors.
          setState({
            status: 'fallback', colors: Array.from({ length: requestedCount }, () => '#8a8a84'), count, job,
            mode: 'fallback', computeMs: null, totalMs: performance.now() - started, sample: null,
            error: reason instanceof Error ? reason.message : '无法提取照片主色。',
          })
        }
      }
      void extract()
    }

    return () => { controller.abort(); version.current += 1 }
  }, [photo, count])

  return state
}
