import './updates'
import { z } from 'zod'
import {
  app,
  auth,
  sql,
  guard,
  current,
  fail,
  now,
  read,
  audit,
  digest,
  invalidate,
  type C,
} from './common'
import { checkPin, unbind } from './auth'
import { token, type WireItem } from '../shared/crypto'
import { registrationModes } from '../shared/registration'
const item = z.object({
  id: z.uuid(),
  box: z
    .string()
    .max(65536)
    .regex(/^v1\.[\w-]{16}\.[\w-]{23,}$/),
})
const path = '/vault/items'
app.get(path, async (c) => {
  const u = auth(c)
  const after = c.req.query('after') || ''
  const { results } = await sql(
    c,
    'SELECT id,version,box,updated FROM vault_items WHERE owner=? AND id>? AND box IS NOT NULL ORDER BY id LIMIT 41',
    u.id,
    after,
  ).all<WireItem>()
  return c.json({
    autoLockMinutes: u.autoLockMinutes,
    items: results.slice(0, 40),
    next: results.length > 40 ? results[39].id : null,
  })
})
app.get(path + '/:id', async (c) => {
  const u = auth(c)
  const r = await sql(
    c,
    'SELECT id,version,box,updated FROM vault_items WHERE owner=? AND id=? AND box IS NOT NULL',
    u.id,
    c.req.param('id'),
  ).first()
  return r ? c.json(r) : fail(404, '记录不存在')
})
for (const many of [true, false]) {
  app.post(path + (many ? '/batch' : ''), async (c) => {
    const u = auth(c)
    const group = many ? await read(c, z.array(item).min(1).max(20)) : [await read(c, item)]
    const ts = Date.now()
    const rows = await c.env.DB.batch<WireItem>([
      current(c, u),
      ...group.map((b) =>
        sql(
          c,
          `INSERT INTO vault_items VALUES(?,?,1,?,?)
 ON CONFLICT(owner,id) DO UPDATE SET version=version WHERE box=excluded.box AND version=1
 RETURNING id,version,updated`,
          u.id,
          b.id,
          b.box,
          ts,
        ),
      ),
    ])
    const results = group.map((b, i) => rows[i + 1].results[0] || { id: b.id, error: 'conflict' })
    if (!many && !rows[1].results.length) return fail(409, '记录已存在')
    return c.json({ results })
  })
}
app.on(['PUT', 'DELETE'], path + '/:id', async (c) => {
  const u = auth(c),
    id = c.req.param('id')
  const version = Number(c.req.header('If-Match')?.replace(/^"(\d+)"$/, '$1'))
  if (!Number.isSafeInteger(version) || version < 1) return fail(400, '缺少版本')
  const box = c.req.method === 'DELETE' ? null : (await read(c, item.pick({ box: true }))).box
  const [, r] = await c.env.DB.batch([
    current(c, u),
    sql(
      c,
      'UPDATE vault_items SET version=version+1,box=?,updated=? WHERE owner=? AND id=? AND version=? AND box IS NOT NULL RETURNING id,version,updated',
      box,
      Date.now(),
      u.id,
      id,
      version,
    ),
  ])
  if (!r.results.length) {
    if (!(await sql(c, 'SELECT 1 FROM vault_items WHERE owner=? AND id=?', u.id, id).first()))
      return fail(404, '记录不存在')
    return fail(412, '另一台设备已修改或删除该记录，请核对新版后再保存')
  }
  return c.json(r.results[0])
})
const admin = (c: C) => {
  const u = auth(c)
  if (u.role !== 'admin') return fail(403, '需要管理员权限')
  return u
}
app.post('/admin/registration', async (c) => {
  const u = admin(c)
  const { mode, code } = await read(
    c,
    z.strictObject({ mode: z.enum(registrationModes), code: z.string().regex(/^\d{6}$/) }),
  )
  await checkPin(c, code)
  await c.env.DB.batch([
    current(c, u),
    guard(c, 'SELECT 1 FROM registration_settings WHERE id=1 AND mode<>?', mode),
    sql(c, 'UPDATE registration_settings SET mode=? WHERE id=1', mode),
    audit(c, u.id, 'registration-' + mode, 'site'),
  ])
  return c.json({ mode })
})
app.get('/admin/users', async (c) => {
  admin(c)
  return c.json(
    (
      await sql(
        c,
        'SELECT u.id,u.username,u.role,u.status,u.created, f.uid IS NOT NULL AS mfa FROM users u LEFT JOIN login_factors f ON u.id=f.uid ORDER BY created DESC',
      ).all()
    ).results,
  )
})
app.get('/admin/invites', async (c) => {
  admin(c)
  return c.json(
    (
      await sql(
        c,
        'SELECT digest,expires,created,revoked,used_by FROM invites ORDER BY created DESC LIMIT 100',
      ).all()
    ).results,
  )
})
app.post('/admin/invites', async (c) => {
  const u = admin(c),
    code = token(24)
  const { days } = await read(c, z.object({ days: z.number().int().min(1).max(30) }))
  const d = await digest(code)
  await c.env.DB.batch([
    current(c, u),
    sql(
      c,
      'INSERT INTO invites(digest,issuer,expires,created) VALUES(?,?,?,?)',
      d,
      u.id,
      now() + days * 86400,
      now(),
    ),
    audit(c, u.id, 'invite', d.slice(0, 8)),
  ])
  return c.json({ code })
})
app.delete('/admin/invites/:id', async (c) => {
  const u = admin(c),
    d = c.req.param('id')
  await c.env.DB.batch([
    current(c, u),
    guard(
      c,
      'SELECT 1 FROM invites WHERE digest=? AND used_by IS NULL AND revoked IS NULL AND expires>?',
      d,
      now(),
    ),
    sql(c, 'UPDATE invites SET revoked=? WHERE digest=? AND used_by IS NULL', now(), d),
    audit(c, u.id, 'revoke-invite', d.slice(0, 8)),
  ])
  return c.json({ ok: true })
})
app.get('/admin/audit', async (c) => {
  admin(c)
  return c.json(
    (
      await sql(
        c,
        'SELECT a.id,a.created,coalesce(u.username,actor) AS actor,a.action,coalesce(t.username,target) AS target FROM audit_events a LEFT JOIN users u ON u.id=a.actor LEFT JOIN users t ON t.id=a.target ORDER BY a.id DESC LIMIT 100',
      ).all()
    ).results,
  )
})
app.post('/admin/users/:id/:action', async (c) => {
  const u = admin(c),
    id = c.req.param('id'),
    action = c.req.param('action')
  if (!['reset-2fa', 'enable', 'disable'].includes(action)) return fail(404, '未知操作')
  const { code } = await read(c, z.object({ code: z.string().regex(/^\d{6}$/) }))
  await checkPin(c, code)
  const ops =
    action === 'reset-2fa'
      ? unbind(c, id, u.id)
      : [
          sql(
            c,
            'UPDATE users SET status=? WHERE id=?',
            action === 'enable' ? 'active' : 'disabled',
            id,
          ),
          ...invalidate(c, id),
          audit(c, u.id, action, id),
        ]
  await c.env.DB.batch([
    current(c, u),
    guard(c, "SELECT 1 FROM users WHERE role='user' AND id=?", id),
    ...ops,
  ])
  return c.json({ ok: true })
})
export default app
