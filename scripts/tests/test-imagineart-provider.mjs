#!/usr/bin/env node
/**
 * ImagineArt provider contract tests with a mocked fetch.
 * No live generation runs here; responses mimic the public API shape.
 *
 * Run: npx tsx scripts/tests/test-imagineart-provider.mjs
 */
import assert from 'node:assert/strict'
import {
  imagineArtImageProvider,
  imagineArtVideoProvider,
  waitForGeneration,
} from '../../src-cutia/lib/ai/providers/imagineart.ts'

const calls = []
let queue = []

globalThis.fetch = async (url, options = {}) => {
  calls.push({ url, options })
  const next = queue.shift()
  assert.ok(next, `unexpected fetch to ${url}`)
  return {
    ok: next.ok ?? true,
    status: next.status ?? 200,
    json: async () => next.json,
    text: async () => next.text ?? '',
  }
}

const reset = (responses) => {
  calls.length = 0
  queue = [...responses]
}

// Image: submit, poll once while running, then complete.
reset([
  { json: { data: { id: 'img-1', status: 'pending' } } },
  { json: { data: { id: 'img-1', status: 'running' } } },
  {
    json: {
      data: {
        id: 'img-1',
        status: 'completed',
        images: [{ url: 'https://cdn.example.com/out.png' }],
      },
    },
  },
])
// The provider polls every 5s; patch the timer so the test stays fast.
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (fn) => realSetTimeout(fn, 0)
try {
  const images = await imagineArtImageProvider.generateImage({
    request: { prompt: 'a canvas in space', aspectRatio: '16:9' },
    apiKey: 'test-key',
  })
  assert.deepEqual(images, [{ url: 'https://cdn.example.com/out.png' }])
} finally {
  globalThis.setTimeout = realSetTimeout
}
assert.equal(calls[0].url, 'https://api.imagine.art/v1/image/generate')
assert.equal(calls[0].options.headers.Authorization, 'Bearer test-key')
assert.deepEqual(JSON.parse(calls[0].options.body), {
  model: 'imagineart-2.0',
  input: { prompt: 'a canvas in space', aspect_ratio: '16:9' },
})
assert.equal(
  calls[1].url,
  'https://api.imagine.art/v1/generations/img-1/status',
)

// Image with a reference switches to the edit model; an aspect ratio the
// model does not accept is dropped instead of sent upstream.
reset([
  { json: { data: { id: 'img-2' } } },
  {
    json: {
      data: {
        status: 'completed',
        images: [{ url: 'https://cdn.example.com/edit.png' }],
      },
    },
  },
])
await imagineArtImageProvider.generateImage({
  request: {
    prompt: 'make it night',
    aspectRatio: '7:5',
    referenceImageUrl: 'https://example.com/ref.png',
  },
  apiKey: 'test-key',
})
assert.deepEqual(JSON.parse(calls[0].options.body), {
  model: 'imagineart-2.0-edit',
  input: {
    prompt: 'make it night',
    image_urls: ['https://example.com/ref.png'],
  },
})

// A data: reference cannot be fetched by the API, so it fails up front.
await assert.rejects(
  imagineArtImageProvider.generateImage({
    request: { prompt: 'x', referenceImageUrl: 'data:image/png;base64,AA==' },
    apiKey: 'test-key',
  }),
  /must be http\(s\) URLs/,
)

// Failed generation surfaces the upstream error.
reset([
  { json: { data: { id: 'img-3' } } },
  { json: { data: { status: 'failed', error: { message: 'bad prompt' } } } },
])
await assert.rejects(
  imagineArtImageProvider.generateImage({
    request: { prompt: 'x' },
    apiKey: 'test-key',
  }),
  /bad prompt/,
)

// HTTP errors include the status and body.
reset([{ ok: false, status: 401, text: 'invalid key' }])
await assert.rejects(
  imagineArtImageProvider.generateImage({
    request: { prompt: 'x' },
    apiKey: 'test-key',
  }),
  /401 - invalid key/,
)

// Polling gives up after the attempt budget.
reset([
  { json: { data: { status: 'running' } } },
  { json: { data: { status: 'running' } } },
])
await assert.rejects(
  waitForGeneration({ id: 'img-4', apiKey: 'test-key', pollIntervalMs: 0, maxAttempts: 2 }),
  /timed out/,
)

// Video: submit clamps duration and drops unknown resolutions, then the
// task lookup maps completed to succeeded with the video URL.
reset([{ json: { data: { id: 'vid-1' } } }])
const submitted = await imagineArtVideoProvider.submitVideoTask({
  request: { prompt: 'waves', duration: 90, resolution: '4K', aspectRatio: '9:16' },
  apiKey: 'test-key',
})
assert.deepEqual(submitted, { taskId: 'vid-1', status: 'pending' })
assert.deepEqual(JSON.parse(calls[0].options.body), {
  model: 'happy-wan',
  input: { prompt: 'waves', aspect_ratio: '9:16', duration: 45 },
})

reset([
  {
    json: {
      data: {
        status: 'completed',
        videos: [{ url: 'https://cdn.example.com/out.mp4' }],
      },
    },
  },
])
const task = await imagineArtVideoProvider.getVideoTask({
  taskId: 'vid-1',
  apiKey: 'test-key',
})
assert.deepEqual(task, {
  taskId: 'vid-1',
  status: 'succeeded',
  videoUrl: 'https://cdn.example.com/out.mp4',
})

// Missing key fails before any request.
reset([])
await assert.rejects(
  imagineArtVideoProvider.submitVideoTask({ request: { prompt: 'x' }, apiKey: '' }),
  /not configured/,
)
assert.equal(calls.length, 0)

console.log('[test-imagineart-provider] all mocked contract tests passed')
