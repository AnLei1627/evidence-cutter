import { DurableObject } from 'cloudflare:workers'

const enc = new TextEncoder(), DAY = 86400e3
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const fromJson = (s) => JSON.parse(new TextDecoder().decode(unb64(s)))
const emails = (s) => String(s || '').toLowerCase().split(/[\s,;]+/).filter(Boolean)
const fail = (status, code, say) => Object.assign(new Error(code), { status, code, say })

/* ---------- Google sign-in ---------- */
let certs = { at: 0, keys: [] }
async function googleKey(env, kid) {
  if (Date.now() - certs.at > 3600e3 || (!certs.keys.some((k) => k.kid === kid) && Date.now() - certs.at > 60e3)) {
    const r = await fetch(env.GOOGLE_CERTS_URL || 'https://www.googleapis.com/oauth2/v3/certs')
    if (!r.ok) throw fail(502, 'upstream_error', 'Google sign-in could not be checked. Try again.')
    certs = { at: Date.now(), keys: (await r.json()).keys }
  }
  return certs.keys.find((k) => k.kid === kid)
}
export async function checkGoogle(env, jwt) {
  const bad = fail(401, 'session_expired', 'That Google sign-in could not be verified. Sign in again.')
  let h, p, parts
  try { parts = String(jwt).split('.'); if (parts.length !== 3) throw 0; h = fromJson(parts[0]); p = fromJson(parts[1]) } catch { throw bad }
  if (h.alg !== 'RS256') throw bad
  const jwk = await googleKey(env, h.kid)
  if (!jwk) throw bad
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
  let ok = false
  try { ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64(parts[2]), enc.encode(parts[0] + '.' + parts[1])) } catch {}
  const iss = p.iss === 'accounts.google.com' || p.iss === 'https://accounts.google.com'
  if (!ok || !iss || p.aud !== env.GOOGLE_CLIENT_ID || !(p.exp * 1000 > Date.now()) || p.email_verified !== true || !p.email) throw bad
  return { email: p.email.toLowerCase(), name: String(p.name || '') }
}

/* ---------- our own sessions: signed, 30 days, and the list is checked again on every call ---------- */
const hmac = (raw) => crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
const desk = (env) => env.DESK.get(env.DESK.idFromName('main'))
async function issue(env, who) {
  const body = b64(enc.encode(JSON.stringify({ ...who, exp: Date.now() + 30 * DAY })))
  return body + '.' + b64(await crypto.subtle.sign('HMAC', await hmac(await desk(env).sessionKey()), enc.encode(body)))
}
const role = (env, email) => emails(env.ADMIN_EMAILS).includes(email) ? 'admin' : emails(env.ALLOWED_EMAILS).includes(email) ? 'user' : null
async function whoami(env, req) {
  const t = (req.headers.get('Authorization') || '').replace(/^Bearer /, '')
  const out = fail(401, 'session_expired', 'Sign in with Google again.')
  if (!t) throw out
  if (env.ADMIN_TOKEN && env.ADMIN_TOKEN.length >= 24) {
    const [a, b] = await Promise.all([t, env.ADMIN_TOKEN].map((x) => crypto.subtle.digest('SHA-256', enc.encode(x))))
    if (crypto.subtle.timingSafeEqual(a, b)) return { email: 'script', name: '', role: 'admin' }
  }
  const [body, sig] = t.split('.')
  let p, ok = false
  try { ok = await crypto.subtle.verify('HMAC', await hmac(await desk(env).sessionKey()), unb64(sig), enc.encode(body)); p = fromJson(body) } catch {}
  if (!ok || !(p.exp > Date.now())) throw out
  const r = role(env, p.email)
  if (!r) throw fail(403, 'not_granted', 'This Google account has not been given access.')
  return { email: p.email, name: p.name, role: r }
}

/* ---------- Claude ---------- */
function grow(b, d) {
  if (d.type === 'text_delta') b.text = (b.text || '') + d.text
  else if (d.type === 'input_json_delta') b._json = (b._json || '') + d.partial_json
  else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking
  else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature
  else if (d.type === 'citations_delta') b.citations = [...(b.citations || []), d.citation]
}
async function* events(res) {
  let buf = ''
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buf += chunk
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const data = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('')
      buf = buf.slice(i + 2)
      if (data.trim()) yield JSON.parse(data)
    }
  }
}
async function talk(env, prompt, search, send, signal, usage) {
  const messages = [{ role: 'user', content: prompt }], sources = new Map()
  let stop = ''
  for (let turn = 0; turn < 4; turn++) {
    const res = await fetch(env.ANTHROPIC_URL || 'https://api.anthropic.com/v1/messages', {
      method: 'POST', signal,
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.MODEL, max_tokens: 32000, stream: true, messages, ...(search ? { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 8 }] } : {}) }),
    })
    if (!res.ok) {
      console.error('anthropic', res.status, (await res.text()).slice(0, 500))
      throw res.status === 429 || res.status === 529 ? fail(429, 'rate_limited', 'Claude is busy right now. Try again in a minute.')
        : res.status === 413 ? fail(413, 'prompt_too_large', 'The article is too long. Paste only the section you need.')
        : fail(502, 'upstream_error', res.status === 401 || res.status === 403 ? 'The site’s Claude key is not working. Tell the site owner.' : 'Claude could not answer. Try again.')
    }
    const blocks = []
    for await (const e of events(res)) {
      if (e.type === 'message_start') usage.in += (e.message.usage?.input_tokens || 0) + (e.message.usage?.cache_read_input_tokens || 0) + (e.message.usage?.cache_creation_input_tokens || 0)
      else if (e.type === 'content_block_start') {
        blocks[e.index] = { ...e.content_block }
        if (e.content_block.type === 'web_search_tool_result') {
          if (Array.isArray(e.content_block.content)) for (const r of e.content_block.content) if (r.url) sources.set(r.url, String(r.title || ''))
          await send({ search: 1 })
        }
      } else if (e.type === 'content_block_delta') {
        grow(blocks[e.index], e.delta)
        if (e.delta.type === 'text_delta') await send({ d: e.delta.text })
      } else if (e.type === 'content_block_stop') {
        const b = blocks[e.index]
        if (b?._json !== undefined) { try { b.input = JSON.parse(b._json || '{}') } catch {} delete b._json }
      } else if (e.type === 'message_delta') {
        stop = e.delta.stop_reason || stop
        usage.out += e.usage?.output_tokens || 0
        usage.searches += e.usage?.server_tool_use?.web_search_requests || 0
      } else if (e.type === 'error') throw e.error?.type === 'overloaded_error' ? fail(429, 'rate_limited', 'Claude is busy right now. Try again in a minute.') : fail(502, 'upstream_error', 'Claude stopped partway. Try again.')
    }
    if (stop !== 'pause_turn') break
    messages.push({ role: 'assistant', content: blocks.filter(Boolean) })
  }
  if (stop === 'refusal') throw fail(422, 'refused', 'Claude declined this request.')
  await send({ done: 1, truncated: stop === 'max_tokens' || stop === 'pause_turn', sources: [...sources].map(([url, title]) => ({ url, title })) })
}
async function ask(env, ctx, who, req) {
  const { prompt, webSearch } = await body(req, 300e3)
  if (typeof prompt !== 'string' || !prompt.trim()) throw fail(400, 'invalid_request', 'Nothing to send.')
  if (!env.ANTHROPIC_API_KEY) throw fail(503, 'upstream_error', 'The site’s Claude key has not been set up yet.')
  const cap = Number(env.DAILY_CALLS) || 60
  if (!(await desk(env).take(who.email, cap))) throw fail(429, 'rate_limited', `You have used today’s ${cap} requests. They reset at midnight UTC.`)
  const { readable, writable } = new TransformStream(), w = writable.getWriter(), stop = new AbortController(), usage = { in: 0, out: 0, searches: 0 }
  const send = async (o) => { try { await w.write(enc.encode('data: ' + JSON.stringify(o) + '\n\n')) } catch { stop.abort(); throw fail(499, 'cancelled', '') } }
  ctx.waitUntil((async () => {
    try { await talk(env, prompt, webSearch === true, send, stop.signal, usage) }
    catch (e) { if (!e.code) console.error(e); try { await send({ error: { code: e.code || 'upstream_error', say: e.say || 'Something went wrong. Try again.' } }) } catch {} }
    try { await w.close() } catch {}
    await desk(env).spent(who.email, usage.in, usage.out, usage.searches)
  })())
  return new Response(readable, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
}

/* ---------- feedback and storage ---------- */
async function body(req, max) {
  const t = await req.text()
  if (t.length > max) throw fail(413, 'prompt_too_large', 'That is too large to send.')
  try { const o = JSON.parse(t); if (o && typeof o === 'object') return o } catch {}
  throw fail(400, 'invalid_request', 'That request could not be read.')
}
const cut = (s, n) => (typeof s === 'string' ? s.slice(0, n) : '')
const ID = /^[A-Za-z0-9-]{8,64}$/

export class Desk extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS feedback(id TEXT PRIMARY KEY, email TEXT, text TEXT, context TEXT, created_at TEXT, received INTEGER, shot BLOB, status TEXT DEFAULT 'open', note TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS usage(day TEXT, email TEXT, calls INTEGER DEFAULT 0, tin INTEGER DEFAULT 0, tout INTEGER DEFAULT 0, searches INTEGER DEFAULT 0, PRIMARY KEY(day, email));`)
  }
  async sessionKey() {
    let k = await this.ctx.storage.get('sessionKey')
    if (!k) { k = crypto.getRandomValues(new Uint8Array(32)); await this.ctx.storage.put('sessionKey', k) }
    return k
  }
  take(email, cap) {
    const day = new Date().toISOString().slice(0, 10)
    this.sql.exec('INSERT OR IGNORE INTO usage(day, email) VALUES(?, ?)', day, email)
    return this.sql.exec('UPDATE usage SET calls = calls + 1 WHERE day = ? AND email = ? AND calls < ? RETURNING calls', day, email, cap).toArray().length > 0
  }
  spent(email, tin, tout, searches) {
    this.sql.exec('UPDATE usage SET tin = tin + ?, tout = tout + ?, searches = searches + ? WHERE day = ? AND email = ?', tin, tout, searches, new Date().toISOString().slice(0, 10), email)
  }
  usage() { return this.sql.exec('SELECT * FROM usage ORDER BY day DESC, email LIMIT 60').toArray() }
  add(f) {
    const n = this.sql.exec('SELECT COUNT(*) AS n FROM feedback WHERE email = ? AND received > ?', f.email, Date.now() - DAY).one().n
    if (n >= 50) return false
    this.sql.exec('INSERT OR IGNORE INTO feedback(id, email, text, context, created_at, received, shot) VALUES(?, ?, ?, ?, ?, ?, ?)', f.id, f.email, f.text, f.context, f.created_at, Date.now(), f.shot)
    return true
  }
  list(status, email) {
    return this.sql.exec(`SELECT id, email, text, context, created_at, received, status, note, shot IS NOT NULL AS has_shot FROM feedback WHERE (?1 = 'all' OR status = ?1) AND (?2 = '' OR email = ?2) ORDER BY received DESC LIMIT 300`, status, email || '').toArray()
  }
  shot(id) { return this.sql.exec('SELECT shot FROM feedback WHERE id = ?', id).toArray()[0]?.shot || null }
  mark(id, status, note) { return this.sql.exec('UPDATE feedback SET status = ?, note = ? WHERE id = ? RETURNING id', status, note, id).toArray().length > 0 }
}

async function route(req, env, ctx) {
  const path = new URL(req.url).pathname, is = (m, p) => req.method === m && path === p
  if (is('GET', '/health')) return Response.json({ ok: true, ready: !!(env.ANTHROPIC_API_KEY && (env.ALLOWED_EMAILS || env.ADMIN_EMAILS)) })
  if (is('POST', '/login')) {
    const who = await checkGoogle(env, (await body(req, 8e3)).credential), r = role(env, who.email)
    if (!r) throw fail(403, 'not_granted', `${who.email} has not been given access. Ask the site owner to add it.`)
    return Response.json({ token: await issue(env, who), ...who, role: r })
  }
  const who = await whoami(env, req)
  if (is('GET', '/me')) return Response.json(who)
  if (is('POST', '/ask')) return ask(env, ctx, who, req)
  if (is('POST', '/feedback')) {
    const f = await body(req, 2.4e6), text = cut(f.text, 8000).trim()
    if (!ID.test(f.id) || !text) throw fail(400, 'invalid_request', 'Write something first.')
    let shot = null
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(f.shot || '')
    if (m) { shot = unb64(m[1]); if (shot[0] !== 0xff || shot[1] !== 0xd8 || shot.length > 1.7e6) shot = null }
    if (!(await desk(env).add({ id: f.id, email: who.email, text, context: cut(f.context, 6000), created_at: cut(f.created_at, 40), shot }))) throw fail(429, 'rate_limited', 'That is a lot of feedback for one day. Try again tomorrow.')
    return Response.json({ ok: true })
  }
  if (is('GET', '/feedback/mine')) return Response.json({ reports: (await desk(env).list('all', who.email)).slice(0, 20).map(({ id, text, status, note, created_at }) => ({ id, text, status, note, created_at })) })
  if (who.role !== 'admin') throw fail(403, 'not_granted', 'Only the site owner can do that.')
  if (is('GET', '/feedback')) return Response.json({ reports: await desk(env).list(new URL(req.url).searchParams.get('status') || 'open') })
  if (is('GET', '/usage')) return Response.json({ usage: await desk(env).usage() })
  const m = path.match(/^\/feedback\/([A-Za-z0-9-]{8,64})(\/shot)?$/)
  if (m && m[2] && req.method === 'GET') { const s = await desk(env).shot(m[1]); if (s) return new Response(s, { headers: { 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=3600' } }) }
  else if (m && !m[2] && req.method === 'POST') { const b = await body(req, 8e3); if (await desk(env).mark(m[1], b.status === 'open' ? 'open' : 'done', cut(b.note, 1000))) return Response.json({ ok: true }) }
  throw fail(404, 'not_found', 'Not found.')
}

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin'), okOrigin = !origin || String(env.ALLOWED_ORIGINS).split(',').map((s) => s.trim()).includes(origin)
    const cors = { vary: 'Origin', ...(origin && okOrigin ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST', 'access-control-max-age': '86400' } : {}) }
    let res
    if (!okOrigin) res = Response.json({ code: 'not_granted' }, { status: 403 })
    else if (req.method === 'OPTIONS') res = new Response(null, { status: 204 })
    else try { res = await route(req, env, ctx) } catch (e) { if (!e.code) console.error(e); res = Response.json({ code: e.code || 'upstream_error', say: e.say || 'Something went wrong. Try again.' }, { status: e.status || 500 }) }
    res = new Response(res.body, res)
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v)
    return res
  },
}
