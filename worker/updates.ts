import { z } from 'zod'
import { app, auth, sql, audit, current, guard, read, fail, now, type C } from './common'
import { checkPin } from './auth'
import channel from '../shared/channel.json'
import { newer, source, verifyRelease } from '../shared/releases.mjs'
export { channel as releaseChannel }
const path = '/admin/updates'
const admin = (c: C) => {
  const u = auth(c)
  if (u.role !== 'admin') return fail(403, '需要管理员权限')
  return u
}
function hook(c: C) {
  const url = c.env.VAULT_DEPLOY_HOOK
  return url &&
    /^https:\/\/api\.cloudflare\.com\/client\/v4\/workers\/builds\/deploy_hooks\/[A-Za-z0-9_-]{12,256}$/.test(
      url,
    )
    ? url
    : null
}
async function latest(refresh: boolean) {
  // Workers with the template's compatibility date support manual but not error.
  // Never follow redirects. Only a 2xx response may be consumed.
  const r = await fetch(source(channel, undefined) + 'stable.json', {
    redirect: 'manual',
    signal: AbortSignal.timeout(6500),
    cf: { cacheTtl: refresh ? 0 : 900, cacheEverything: true },
  })
  if (!r.ok) throw Error('unavailable')
  const envelope = await r.json()
  const release = await verifyRelease(envelope, channel.publicKey)
  return { envelope, release }
}
app.get(path, async (c) => {
  admin(c)
  const job = await sql(
    c,
    'SELECT id,target,state,created,expires FROM upgrades ORDER BY rowid DESC LIMIT 1',
  ).first<{ id: string; target: string; state: string; created: number; expires: number }>()
  const base = { version: channel.version, hook: !!hook(c), job }
  const installed = await sql(c, 'SELECT installed,paused FROM installation WHERE id=1').first<{
    installed: string
    paused: number
  }>()
  if (installed?.paused) return c.json({ ...base, warning: '部署已暂停，请先核对运行版本和恢复记录。' })
  if (!channel.publicKey) return c.json({ ...base, warning: '当前为开发版，尚未连接正式发布源。' })
  if (installed?.installed !== channel.version)
    return c.json({ ...base, warning: '当前版本尚未完成部署核对，请检查构建记录。' })
  try {
    const { release } = await latest(c.req.query('refresh') === '1')
    return c.json({ ...base, latest: newer(release.version, channel.version) ? release : null })
  } catch {
    return c.json({ ...base, warning: '未能获取或验证新版清单，当前版本可继续使用。' })
  }
})
app.post(path + '/confirm', async (c) => {
  const u = admin(c)
  const b = await read(
    c,
    z.strictObject({
      version: z.string().max(30),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      code: z.string().regex(/^\d{6}$/),
      manual: z.boolean(),
    }),
  )
  if (!channel.publicKey) return fail(409, '此版本未连接发布源')
  const result = await latest(true).catch(() => null)
  if (!result) return fail(409, '发布清单无法验证，请稍后重试')
  const { release, envelope } = result
  if (release.version !== b.version || release.digest !== b.digest || !newer(b.version, channel.version))
    return fail(409, '版本信息已变化，请重新检查')
  await checkPin(c, b.code)
  const id = crypto.randomUUID()
  await c.env.DB.batch([
    current(c, u),
    guard(
      c,
      'SELECT 1 FROM installation WHERE id=1 AND installed=? AND paused=0 AND initial_build IS NULL',
      channel.version,
    ),
    sql(c, "UPDATE upgrades SET state='cancelled' WHERE state='approved' AND expires<=unixepoch()"),
    sql(
      c,
      `INSERT INTO upgrades(id,site,actor,base,target,digest,manifest,created,expires,manual,state)
 SELECT ?,site,?,?,?,?,?,?,?,?,'approved' FROM installation WHERE id=1`,
      id,
      u.id,
      channel.version,
      b.version,
      b.digest,
      JSON.stringify(envelope),
      now(),
      now() + 1800,
      Number(b.manual || !hook(c)),
    ),
    audit(c, u.id, 'approve-update', b.version),
  ])
  const url = hook(c)
  if (!b.manual && url) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      })
      if (r.ok) return c.json({ id, submitted: true })
    } catch {
      /* A lost receipt must not automatically start a second build. */
    }
  }
  return c.json({ id, submitted: false })
})
app.post(path + '/cancel', async (c) => {
  const u = admin(c)
  const { id } = await read(c, z.strictObject({ id: z.uuid() }))
  await c.env.DB.batch([
    current(c, u),
    guard(c, "SELECT 1 FROM upgrades WHERE id=? AND state='approved'", id),
    sql(c, "UPDATE upgrades SET state='cancelled' WHERE id=?", id),
    audit(c, u.id, 'cancel-update', id),
  ])
  return c.json({ ok: true })
})
