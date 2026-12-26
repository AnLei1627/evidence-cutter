// Runs the real Worker locally (wrangler dev) against a fake Google and a fake Claude.
import { spawn } from 'node:child_process'
import http from 'node:http'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
const S = crypto.subtle, u = (b) => Buffer.from(b).toString('base64url'), alg = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }
const good = await S.generateKey(alg, true, ['sign', 'verify']), evil = await S.generateKey(alg, true, ['sign', 'verify'])
const CID = '1-test.apps.googleusercontent.com', now = () => Math.floor(Date.now() / 1000)
const jwt = async (over = {}, key = good, head = {}) => { const a = u(JSON.stringify({ alg: 'RS256', kid: 'k1', ...head })) + '.' + u(JSON.stringify({ iss: 'https://accounts.google.com', aud: CID, exp: now() + 600, email: 'kid@example.com', email_verified: true, name: 'Kid', ...over })); return a + '.' + u(await S.sign('RSASSA-PKCS1-v1_5', key.privateKey, Buffer.from(a))) }
const calls = []; let mode = 'ok'
const fake = http.createServer(async (q, r) => {
  if (q.url === '/certs') return r.end(JSON.stringify({ keys: [{ ...(await S.exportKey('jwk', good.publicKey)), kid: 'k1' }] }))
  let b = ''; for await (const c of q) b += c; b = JSON.parse(b); calls.push({ b, key: q.headers['x-api-key'] })
  if (mode === '401') { r.statusCode = 401; return r.end('{"error":{"message":"secret detail"}}') }
  r.setHeader('content-type', 'text/event-stream'); const ev = (o) => r.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`)
  ev({ type: 'message_start', message: { usage: { input_tokens: 10 } } })
  if (b.tools && b.messages.length === 1) {
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} } }); ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"x"}' } }); ev({ type: 'content_block_stop', index: 0 })
    ev({ type: 'content_block_start', index: 1, content_block: { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: 'https://a.org/x', title: 'A', encrypted_content: 'zz' }] } }); ev({ type: 'content_block_stop', index: 1 })
    ev({ type: 'message_delta', delta: { stop_reason: 'pause_turn' }, usage: { output_tokens: 2 } }); return r.end()
  }
  ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }); ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel⟦' } }); ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo⟧' } }); ev({ type: 'content_block_stop', index: 0 })
  ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }); r.end()
}).listen(8911)
const V = { GOOGLE_CERTS_URL: 'http://127.0.0.1:8911/certs', ANTHROPIC_URL: 'http://127.0.0.1:8911/v1', GOOGLE_CLIENT_ID: CID, ANTHROPIC_API_KEY: 'test-key', ALLOWED_EMAILS: 'Kid@example.com', ADMIN_EMAILS: 'boss@example.com', ADMIN_TOKEN: 'x'.repeat(30), DAILY_CALLS: '3', ALLOWED_ORIGINS: 'https://site.test' }
const p = spawn('npx', ['wrangler', 'dev', '--port', '8912', '--persist-to', mkdtempSync(tmpdir() + '/ec-'), ...Object.entries(V).flatMap(([k, v]) => ['--var', `${k}:${v}`])], { stdio: 'pipe', detached: true, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
let log = ''; p.stdout.on('data', (d) => log += d); p.stderr.on('data', (d) => log += d)
const B = 'http://127.0.0.1:8912', call = async (path, o = {}, t) => { const r = await fetch(B + path, { method: o.body ? 'POST' : 'GET', ...o, headers: { Origin: 'https://site.test', ...(t ? { Authorization: 'Bearer ' + t } : {}), ...o.headers }, body: o.body && JSON.stringify(o.body) }); const text = await r.text(); let j; try { j = JSON.parse(text) } catch {} return { s: r.status, j, text, h: r.headers } }
try {
  for (let i = 0; ; i++) { try { if ((await call('/health')).j.ready) break } catch {} if (i > 80) throw new Error('worker did not start\n' + log); await new Promise((r) => setTimeout(r, 500)) }
  const login = async (c) => call('/login', { body: { credential: c } })
  for (const [n, c] of Object.entries({ forged: await jwt({}, evil), aud: await jwt({ aud: 'other' }), iss: await jwt({ iss: 'https://evil' }), old: await jwt({ exp: now() - 5 }), unverified: await jwt({ email_verified: false }), none: await jwt({}, good, { alg: 'none' }), junk: 'a.b.c' })) assert.equal((await login(c)).s, 401, n)
  assert.equal((await login(await jwt({ email: 'stranger@example.com' }))).s, 403)
  const kid = (await login(await jwt())).j, boss = (await login(await jwt({ email: 'boss@example.com' }))).j
  assert.equal(kid.role, 'user'); assert.equal(boss.role, 'admin')
  assert.equal((await call('/me')).s, 401); assert.equal((await call('/me', {}, kid.token)).j.email, 'kid@example.com')
  const forged = Buffer.from(JSON.stringify({ email: 'boss@example.com', exp: Date.now() + 1e9 })).toString('base64url') + '.' + kid.token.split('.')[1]
  assert.equal((await call('/me', {}, forged)).s, 401)
  assert.equal((await fetch(B + '/health', { headers: { Origin: 'https://evil.test' } })).status, 403)
  assert.equal((await call('/ask', { body: { prompt: 'hi' } })).s, 401)
  const ev = (t) => t.split('\n\n').filter(Boolean).map((x) => JSON.parse(x.slice(6)))
  let r = ev((await call('/ask', { body: { prompt: 'hi' } }, kid.token)).text)
  assert.equal(r.filter((x) => x.d).map((x) => x.d).join(''), 'Hel⟦lo⟧'); assert.equal(calls[0].key, 'test-key'); assert.equal(calls[0].b.tools, undefined)
  r = ev((await call('/ask', { body: { prompt: 'hi', webSearch: true } }, kid.token)).text)
  assert.deepEqual(r.at(-1).sources, [{ url: 'https://a.org/x', title: 'A' }]); assert.deepEqual(calls[2].b.messages[1].content[0].input, { query: 'x' }); assert.equal(calls[2].b.messages[1].content[1].content[0].encrypted_content, 'zz')
  mode = '401'; const e = (await call('/ask', { body: { prompt: 'hi' } }, kid.token)).text; assert.match(e, /key is not working/); assert.doesNotMatch(e, /secret detail|test-key/); mode = 'ok'
  assert.equal((await call('/ask', { body: { prompt: 'hi' } }, kid.token)).s, 429)
  const jpg = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 1, 2, 3]).toString('base64'), id = 'evidence-12345678'
  for (let i = 0; i < 2; i++) assert.equal((await call('/feedback', { body: { id, text: 'Make it blue', context: 'c', created_at: 'now', shot: jpg } }, kid.token)).s, 200)
  assert.equal((await call('/feedback', {}, kid.token)).s, 403); assert.equal((await call('/feedback/' + id, { body: { status: 'done' } }, kid.token)).s, 403)
  const L = (await call('/feedback', {}, boss.token)).j.reports; assert.equal(L.length, 1); assert.equal(L[0].email, 'kid@example.com'); assert.equal(L[0].has_shot, 1)
  assert.equal((await call(`/feedback/${id}/shot`, {}, boss.token)).h.get('content-type'), 'image/jpeg'); assert.equal((await call(`/feedback/${id}/shot`, {}, kid.token)).s, 403)
  assert.equal((await call('/feedback/' + id, { body: { status: 'done', note: 'Now blue' } }, V.ADMIN_TOKEN)).s, 200)
  assert.equal((await call('/feedback/mine', {}, kid.token)).j.reports[0].note, 'Now blue'); assert.equal((await call('/feedback', {}, boss.token)).j.reports.length, 0)
  const U = (await call('/usage', {}, boss.token)).j.usage[0]; assert.equal(U.calls, 3); assert.ok(U.tin >= 30)
  console.log('worker: all checks passed')
} catch (e) { console.error(e, log.slice(-1500)); process.exitCode = 1 } finally { try { process.kill(-p.pid) } catch {} fake.close(); setTimeout(() => process.exit(), 300) }
