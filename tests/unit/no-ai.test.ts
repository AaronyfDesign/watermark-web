import { readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const sourceRoot = join(root, 'src')
const textExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.css', '.html', '.svg'])
const rules = [
  { name: 'network transport', pattern: /\b(?:fetch|XMLHttpRequest|XHR|WebSocket|EventSource|sendBeacon|GM_xmlhttpRequest)\b/i },
  { name: 'AI SDK or service', pattern: /(?:\b(?:deepseek|glm(?:-\d[\w.-]*)?|openrouter|openai|anthropic|claude|chatgpt|langchain|llamaindex|huggingface|replicate|cohere|groq|mistral|zhipu|dashscope|qwen|gemini|ollama)\b|@ai-sdk\/|@google\/(?:genai|generative-ai)|@huggingface\/|\bvercel[\s/-]+ai\b|(?:from\s*|import\s*\(|require\s*\()['"]ai['"]|\b(?:bigmodel|siliconflow)\.(?:cn|com)\b)/i },
  { name: 'proxy or userscript runtime', pattern: /\b(?:deno|tampermonkey|greasemonkey|userscript)\b/i },
  { name: 'API credential', pattern: /(?:api[_-]?key|\bx-api-key\b|\b(?:openai|anthropic|deepseek|glm|openrouter)[_-]?(?:key|token)\b|\bsk-(?:proj-)?[a-z0-9_-]{16,})/i },
  { name: 'automatic text generation', pattern: /\b(?:generateText|streamText|generateContent|chatCompletions?|systemPrompt|modelName|modelId|modelEndpoint)\b|(?:文案生成器|自动生成文案|模型选择|模型接口)/i },
] as const

function violations(text: string): string[] {
  return rules.filter(({ pattern }) => pattern.test(text)).map(({ name }) => name)
}
function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.isFile() && textExtensions.has(extname(entry.name)) ? [path] : []
  })
}

describe('P08 local-only application static regression', () => {
  it('scans all runtime source, including workers, but never requirements, docs or tests', () => {
    const files = sourceFiles(sourceRoot)
    expect(files.length).toBeGreaterThan(0)
    expect(files).toContain(join(sourceRoot, 'App.tsx'))
    expect(files.some((path) => relative(sourceRoot, path).startsWith('workers/'))).toBe(true)
    const found = files.flatMap((path) => violations(`${relative(sourceRoot, path)}\n${readFileSync(path, 'utf8')}`)
      .map((rule) => `${relative(root, path)}: ${rule}`))
    expect(found).toEqual([])
    expect(files.some((path) => relative(sourceRoot, path).startsWith('styles/i-am-slogan/'))).toBe(true)
  })

  it('has no AI, credential or network SDK in package runtime dependencies', () => {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
    }
    expect(Object.keys(manifest.dependencies ?? {})).toContain('react')
    const runtime = { ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies }
    const found = Object.entries(runtime).flatMap(([name, version]) => {
      const matches = violations(`${name} ${version}`)
      if (/^(?:ai|axios|ky|got|undici|node-fetch|cross-fetch|xhr2|ws|eventsource|superagent)$|^@(?:ai-sdk|langchain|anthropic-ai|openai)\//i.test(name)) matches.push('runtime network or AI dependency')
      return matches.map((rule) => `${name}: ${rule}`)
    })
    expect(found).toEqual([])
  })

  it.each([
    'fetch(url)', 'globalThis["fetch"](url)', 'const request = window.fetch',
    'new XMLHttpRequest()', 'new XHR()', 'new WebSocket(url)', 'new EventSource(url)',
    'navigator.sendBeacon(url, body)', 'GM_xmlhttpRequest({ url })',
    'import OpenAI from "openai"', 'import { generateText } from "ai"', 'import AI from "ai"', 'import("ai")',
    'import { createOpenAI } from "@ai-sdk/openai"', 'https://api.deepseek.com',
    'https://openrouter.ai/api/v1', 'model: "glm-4"', 'Deno.serve(handler)',
    'apiKey: secret', 'OPENAI_API_KEY', 'headers["x-api-key"] = secret',
    '自动生成文案',
  ])('detects the forbidden runtime example %s instead of silently skipping it', (example) => {
    expect(violations(example).length).toBeGreaterThan(0)
  })

  it('does not confuse local image metadata, fonts or manual statement editing with AI', () => {
    expect(violations('const { Model, Make } = exif; const statement = "STILL BLOOMING"; document.fonts.load("400 16px Inter");')).toEqual([])
  })
})
