// @vitest-environment node
import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import type { ConfigEnv } from 'vite'
import { describe, expect, it } from 'vitest'
import viteConfig from '../../vite.config'

const root = fileURLToPath(new URL('../../', import.meta.url))

async function configFor(environment: ConfigEnv) {
  if (typeof viteConfig !== 'function') throw new Error('Expected a command-aware Vite config')
  return viteConfig(environment)
}

describe('GitHub Pages build', () => {
  it.each([
    { command: 'serve', mode: 'development', isPreview: false, base: '/' },
    { command: 'build', mode: 'production', isPreview: false, base: '/watermark-web/' },
    { command: 'serve', mode: 'production', isPreview: true, base: '/watermark-web/' },
  ] as const)('$command ($mode, preview=$isPreview) uses $base', async ({ base, ...environment }) => {
    expect((await configFor(environment)).base).toBe(base)
  })

  it('binds the entry router to the Vite base instead of hard-coding a deployment path', async () => {
    const main = await readFile(new URL('../../src/main.tsx', import.meta.url), 'utf8')
    expect(main).toMatch(/<BrowserRouter\s+basename=\{import\.meta\.env\.BASE_URL\}/u)
  })

  it('emits an identical SPA fallback, empty .nojekyll and prefixed assets without writing dist', async () => {
    const config = await configFor({ command: 'build', mode: 'production' })
    const result = await build({
      ...config,
      root,
      configFile: false,
      logLevel: 'silent',
      build: { write: false },
    })
    const outputs = (Array.isArray(result) ? result : [result]).flatMap((output) => {
      if (!('output' in output)) throw new Error('Unexpected watch build')
      return output.output
    })
    function assetBytes(fileName: string) {
      const asset = outputs.find((output) => output.fileName === fileName)
      if (!asset || asset.type !== 'asset') throw new Error(`Missing asset: ${fileName}`)
      return typeof asset.source === 'string' ? Buffer.from(asset.source, 'utf8') : Buffer.from(asset.source)
    }

    const index = assetBytes('index.html')
    expect(index.byteLength).toBeGreaterThan(0)
    expect(assetBytes('404.html')).toEqual(index)
    expect(assetBytes('.nojekyll').byteLength).toBe(0)
    const html = index.toString('utf8')
    expect(html).not.toContain('/src/main.tsx')
    expect(html).not.toMatch(/(?:src|href)="\/assets\//u)
    const assetLinks = [...html.matchAll(/(?:src|href)="\/watermark-web\/(assets\/[^"?#]+)"/gu)]
    expect(assetLinks.length).toBeGreaterThanOrEqual(2)
    for (const [, fileName] of assetLinks) {
      expect(outputs.some((output) => output.fileName === fileName)).toBe(true)
    }
    expect(outputs.some((output) => /palette\.worker-.*\.js$/u.test(output.fileName))).toBe(true)
    expect(outputs.some((output) => output.fileName.endsWith('.woff2'))).toBe(true)
  }, 30_000)
})
