import { configuration } from './config'
import { Hono, type Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { aes, bytes, encode, decode, token, type Profile } from '../shared/crypto'
type Session = Profile & { epoch: number; digest: string }
type Env = {
  Bindings: {
    DB: D1Database
    VAULT_SECRET: string
    VAULT_BOOTSTRAP?: string
    VAULT_DEPLOY_HOOK?: string
    VAULT_BUILD?: string
  }
  Variables: { user: Session }
}
export const app = new Hono<Env>().basePath('/api/v1')
export type C = Context<Env>
export const now = () => Math.floor(Date.now() / 1000)
export const fail = (status: 400 | 401 | 403 | 404 | 409 | 412 | 429, message: string): never => {
  throw new HTTPException(status, { message })
}
export const sql = (c: C, q: string, ...args: unknown[]) => c.env.DB.prepare(q).bind(...args)
export const audit = (c: C, actor: string, action: string, target: string) =>
  sql(
    c,
    'INSERT INTO audit_events(actor,action,target,created) VALUES(?,?,?,?)',
    actor,
    action,
    target,
    now(),
  )
export const guard = (c: C, cond: string, ...args: unknown[]) =>
  sql(c, 'INSERT INTO write_guard(ok) SELECT 0 WHERE NOT EXISTS (' + cond + ')', ...args)
export function secret(c: C) {
  return decode(configuration(c.env.VAULT_SECRET).key)
}
export async function mac(c: C, purpose: string, data: string) {
  const k = await crypto.subtle.importKey('raw', secret(c), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])
  return encode(new Uint8Array(await crypto.subtle.sign('HMAC', k, bytes(purpose + ':' + data))))
}
export async function factorKey(c: C) {
  return aes(decode(await mac(c, 'key', 'factor-v1')))
}
export const digest = async (value: string) =>
  encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(value))))
export async function valid(c: C, purpose: string, value: string, expect: string) {
  const k = await crypto.subtle.importKey('raw', secret(c), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'verify',
  ])
  return crypto.subtle.verify('HMAC', k, decode(expect), bytes(purpose + ':' + value))
}
export async function limit(c: C, op: string, who: string, max = 10) {
  const key = await mac(c, 'limits', op + ':' + who + ':' + Math.floor(now() / 300))
  const r = await sql(
    c,
    'INSERT INTO attempts VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1 RETURNING count',
    key,
    now() + 300,
  ).first<{ count: number }>()
  if (!r || r.count > max) fail(429, '尝试次数过多，请稍后再试')
}
export function auth(c: C, ...scopes: string[]) {
  const u = c.get('user')
  if (!u) fail(401, '请重新登录')
  if (!(scopes.length ? scopes : ['full']).includes(u.scope)) fail(403, '请先完成身份验证')
  if (u.scope === 'full' && u.role === 'admin' && !u.mfa) fail(403, '管理员需绑定验证器')
  return u
}
const cookie = '__Host-vault'
export const invalidate = (c: C, id: string) => [
  sql(c, 'UPDATE users SET epoch=epoch+1 WHERE id=?', id),
  sql(c, 'DELETE FROM sessions WHERE uid=?', id),
]
export function clear(c: C) {
  deleteCookie(c, cookie, { secure: true, path: '/', sameSite: 'Strict', httpOnly: true })
}
export function current(c: C, u: Session) {
  return guard(
    c,
    'SELECT 1 FROM users u JOIN sessions s ON u.id=s.uid AND s.epoch=u.epoch WHERE u.id=? AND u.epoch=? AND u.status=? AND s.digest=? AND s.expires>?',
    u.id,
    u.epoch,
    'active',
    u.digest,
    now(),
  )
}
export async function issue(
  c: C,
  id: string,
  epoch: number,
  scope: string,
  extra: D1PreparedStatement[] = [],
) {
  const sid = token(),
    ttl = scope === 'full' ? 15 * 24 * 60 * 60 : 5 * 60
  const old = getCookie(c, cookie)
  const batch = [
    ...extra,
    guard(c, "SELECT 1 FROM users WHERE id=? AND epoch=? AND status='active'", id, epoch),
  ]
  if (old) batch.push(sql(c, 'DELETE FROM sessions WHERE digest=?', await digest(old)))
  batch.push(
    sql(c, 'INSERT INTO sessions VALUES(?,?,?,?,?)', await digest(sid), id, epoch, scope, now() + ttl),
  )
  await c.env.DB.batch(batch)
  setCookie(c, cookie, sid, { httpOnly: true, secure: true, sameSite: 'Strict', path: '/', maxAge: ttl })
  return c.json({ scope, id })
}
export async function read<T extends z.ZodType>(c: C, schema: T): Promise<z.output<T>> {
  const r = schema.safeParse(await c.req.json().catch(() => null))
  if (!r.success) return fail(400, '参数或格式有误，请检查输入')
  return r.data
}
app.onError((e, c) => {
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status)
  if (/UNIQUE constraint|CHECK constraint|FOREIGN KEY constraint/.test(e.message))
    return c.json({ error: '记录或验证状态已经变化，请刷新重试' }, 409)
  return c.json({ error: '服务暂不可用，请检查配置或重试' }, 500)
})
app.notFound((c) => c.json({ error: '未找到接口' }, 404))
app.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  if (
    c.req.method !== 'GET' &&
    (c.req.header('origin') !== new URL(c.req.url).origin ||
      !c.req.header('content-type')?.startsWith('application/json') ||
      c.req.header('X-Vault') !== '1')
  )
    return c.json({ error: '请求来源无效' }, 403)
  // Setup diagnostics must also work before a DB or a service key is available.
  if (c.req.path === '/api/v1/setup/status' && c.req.method === 'GET') return next()
  const sid = getCookie(c, cookie)
  if (sid) {
    const user = await sql(
      c,
      `SELECT u.id,u.username,u.role,u.auto_lock_minutes AS autoLockMinutes,u.epoch,s.scope,s.digest, f.uid IS NOT NULL AS mfa FROM sessions s JOIN users u ON s.uid=u.id AND u.epoch=s.epoch LEFT JOIN login_factors f ON f.uid=u.id WHERE s.digest=? AND s.expires>? AND u.status='active'`,
      await digest(sid),
      now(),
    ).first<Session>()
    if (user) c.set('user', { ...user, mfa: !!user.mfa })
  }
  const owner = c.req.header('X-Vault-Owner')
  if (owner && owner !== c.get('user')?.id) return c.json({ error: '登录账号已变更，请重新登录' }, 401)
  if (
    (c.req.path.includes('/auth/') && c.req.path !== '/api/v1/auth/logout') ||
    c.req.path.includes('/security/') ||
    c.req.path.includes('/admin/')
  ) {
    await limit(c, 'ip', c.req.header('CF-Connecting-IP') || 'local', 150)
    if (Math.random() < 0.04)
      await c.env.DB.batch([
        sql(c, 'DELETE FROM attempts WHERE expires<?', now()),
        sql(c, 'DELETE FROM sessions WHERE expires<?', now()),
      ])
  }
  await next()
})
app.use(
  '*',
  bodyLimit({
    maxSize: 1024 * 1024,
    onError: (c) => c.json({ error: '请求内容过大，请缩小批次' }, 413),
  }),
)
