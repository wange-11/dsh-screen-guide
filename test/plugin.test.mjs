import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../lib/index.js'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ssg-plugin-test-'))
process.env.SSG_DATA_DIR = tmp

function mockCtx() {
  const registeredTools = []
  const routes = new Map()
  const listeners = {}
  const tools = {
    register(def) {
      registeredTools.push(def)
      return () => {
        const i = registeredTools.indexOf(def)
        if (i >= 0) registeredTools.splice(i, 1)
      }
    },
  }
  const exact = new Map()
  const webServer = {
    exact,
    register(route) {
      assert.equal(route.kind, 'exact')
      if (exact.has(route.path)) throw new Error(`webserver: duplicate exact route "${route.path}"`)
      exact.set(route.path, route)
      routes.set(route.path, route.handler)
      return () => { exact.delete(route.path); routes.delete(route.path) }
    },
  }
  const ctx = {
    registeredTools,
    routes,
    listeners,
    tools,
    webServer,
    get(name) {
      if (name === 'tools') return tools
      if (name === 'webServer') return webServer
      return undefined
    },
    on(ev, fn) {
      ;(listeners[ev] = listeners[ev] || []).push(fn)
      return () => {
        const list = listeners[ev] || []
        const i = list.indexOf(fn)
        if (i >= 0) list.splice(i, 1)
      }
    },
    inject(names, cb) {
      if (names.includes('webServer')) cb(ctx)
      if (names.includes('tools')) cb(ctx)
    },
  }
  return ctx
}

function callRoute(handler, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve) => {
    const req = {
      method,
      headers,
      on(ev, fn) {
        if (ev === 'data' && body != null) fn(Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)))
        if (ev === 'end') fn()
      },
      destroy() {},
    }
    const res = {
      status: 0,
      headers: null,
      payload: '',
      writeHead(code, h) { this.status = code; this.headers = h },
      end(data) { this.payload = String(data == null ? '' : data); resolve(this) },
    }
    handler(req, res)
  })
}

test('apply registers tools, routes and the UI pill injector', async (t) => {
  const ctx = mockCtx()
  const cleanup = apply(ctx, { accent: '#22c55e', ringRadius: 50 })
  t.after(() => { try { cleanup() } catch { /* ignore */ } })

  const names = ctx.registeredTools.map((d) => d.name)
  assert.deepEqual(names, ['screen_guide_start', 'screen_guide_status', 'screen_guide_control', 'screen_guide_setup'])
  for (const def of ctx.registeredTools) {
    assert.equal(typeof def.description, 'string')
    assert.equal(def.parameters.type, 'object')
    assert.equal(typeof def.execute, 'function')
    assert.equal(typeof def.output.render, 'function')
  }
  // start tool requires `task`
  const start = ctx.registeredTools[0]
  assert.deepEqual(start.parameters.required, ['task'])

  assert.ok(ctx.routes.has('/dsh-screen-guide/status'))
  assert.ok(ctx.routes.has('/dsh-screen-guide/settings'))
  assert.ok(ctx.routes.has('/dsh-screen-guide/control'))
  assert.ok(ctx.routes.has('/dsh-screen-guide/pill.js'))
  assert.ok(ctx.routes.has('/dsh-screen-guide/health'))

  // index-inject hook adds exactly one script row, idempotently
  const table = []
  for (const fn of ctx.listeners['webserver/index-inject'] || []) fn(table)
  for (const fn of ctx.listeners['webserver/index-inject'] || []) fn(table)
  assert.equal(table.length, 1)
  assert.equal(table[0].kind, 'script')
  assert.ok(table[0].text.includes('/dsh-screen-guide/pill.js'))
})

test('status route reports an idle engine and pill.js is served', async (t) => {
  const ctx = mockCtx()
  const cleanup = apply(ctx, {})
  t.after(() => { try { cleanup() } catch { /* ignore */ } })

  const res = await callRoute(ctx.routes.get('/dsh-screen-guide/status'))
  assert.equal(res.status, 200)
  const json = JSON.parse(res.payload)
  assert.equal(json.ok, true)
  assert.equal(json.state, 'idle')
  assert.equal(json.config.accent, '#ff5a1f')

  const pill = await callRoute(ctx.routes.get('/dsh-screen-guide/pill.js'))
  assert.equal(pill.status, 200)
  assert.ok(pill.payload.includes('/dsh-screen-guide/status'))
  assert.ok(pill.payload.includes('__dshScreenGuidePill'))
})

test('settings route enforces origin, content type and whitelist', async (t) => {
  const ctx = mockCtx()
  const cleanup = apply(ctx, {})
  t.after(() => { try { cleanup() } catch { /* ignore */ } })
  const handler = ctx.routes.get('/dsh-screen-guide/settings')

  const get = await callRoute(handler)
  assert.equal(JSON.parse(get.payload).settings.accent, '#ff5a1f')

  // cross-site write is rejected
  const evil = await callRoute(handler, { method: 'PUT', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: { accent: '#000000' } })
  assert.equal(evil.status, 403)

  // non-JSON content type is rejected
  const wrongCt = await callRoute(handler, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: { accent: '#000000' } })
  assert.equal(wrongCt.status, 415)

  // valid write applies whitelisted keys and rejects the rest
  const ok = await callRoute(handler, {
    method: 'PUT',
    headers: { origin: 'dsh-app://app', 'content-type': 'application/json' },
    body: { accent: '#3B82F6', ringRadius: 60, provider: 'evil', ringRadiusBad: 1 },
  })
  const body = JSON.parse(ok.payload)
  assert.equal(ok.status, 200)
  assert.equal(body.applied.accent, '#3b82f6')
  assert.equal(body.applied.ringRadius, 60)
  assert.ok(body.rejected.includes('provider'))
  assert.equal(body.settings.accent, '#3b82f6')

  // invalid values are rejected, not applied
  const bad = await callRoute(handler, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: { accent: 'red', ringRadius: 9999 },
  })
  const badBody = JSON.parse(bad.payload)
  assert.deepEqual(badBody.applied, {})
  assert.ok(badBody.rejected.includes('accent'))
  assert.ok(badBody.rejected.includes('ringRadius'))
})

test('control route validates actions', async (t) => {
  const ctx = mockCtx()
  const cleanup = apply(ctx, {})
  t.after(() => { try { cleanup() } catch { /* ignore */ } })
  const handler = ctx.routes.get('/dsh-screen-guide/control')

  const wrongMethod = await callRoute(handler, { method: 'GET' })
  assert.equal(wrongMethod.status, 405)

  const unknown = await callRoute(handler, { method: 'POST', headers: { 'content-type': 'application/json' }, body: { action: 'explode' } })
  assert.equal(unknown.status, 400)

  const stop = await callRoute(handler, { method: 'POST', headers: { 'content-type': 'application/json' }, body: { action: 'stop' } })
  assert.equal(stop.status, 200)
  assert.equal(JSON.parse(stop.payload).ok, true)
})

test('cleanup unregisters tools and routes', async (t) => {
  const ctx = mockCtx()
  const cleanup = apply(ctx, {})
  assert.equal(ctx.registeredTools.length, 4)
  assert.ok(ctx.routes.size >= 5)
  cleanup()
  assert.equal(ctx.registeredTools.length, 0)
  assert.equal(ctx.routes.size, 0)
})

test('re-applying the plugin retires the previous instance without a dispose hook', (t) => {
  const ctx = mockCtx()
  apply(ctx, {})
  assert.equal(ctx.registeredTools.length, 4)
  const cleanup2 = apply(ctx, {})
  t.after(() => { try { cleanup2() } catch { /* ignore */ } })
  assert.equal(ctx.registeredTools.length, 4)
  assert.equal(ctx.routes.size, 5)
  assert.equal(ctx.listeners['webserver/index-inject'].length, 1)
  cleanup2()
  assert.equal(ctx.registeredTools.length, 0)
  assert.equal(ctx.routes.size, 0)
})

test('a stale duplicate route left by a skipped dispose is replaced', (t) => {
  const ctx = mockCtx()
  const stale = { kind: 'exact', path: '/dsh-screen-guide/status', handler: async () => {} }
  ctx.webServer.exact.set(stale.path, stale)
  ctx.routes.set(stale.path, stale.handler)
  const cleanup = apply(ctx, {})
  t.after(() => { try { cleanup() } catch { /* ignore */ } })
  assert.notEqual(ctx.routes.get('/dsh-screen-guide/status'), stale.handler)
  assert.equal(ctx.routes.size, 5)
  cleanup()
  assert.equal(ctx.routes.size, 0)
})
