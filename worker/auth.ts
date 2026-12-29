import { pendingClaim } from './setup'
import { z } from 'zod'
import { maxLockMinutes } from '../shared/auto-lock'
import type { RegistrationSettings } from '../shared/registration'
import { TOTP, Secret } from 'otpauth'
import {
  app,
  audit,
  auth,
  clear,
  current,
  digest,
  fail,
  factorKey,
  guard,
  invalidate,
  issue,
  limit,
  mac,
  now,
  read,
  sql,
  valid,
  type C,
} from './common'
import { open, seal, token, random, encode, decode } from '../shared/crypto'
const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{3,48}$/)
const proof = z.string().regex(/^[a-zA-Z0-9_-]{43}$/)
const salt = z.string().regex(/^[a-zA-Z0-9_-]{22}$/)
const wrap = z.string().regex(/^v1\.[\w-]{16}\.[\w-]{79}$/)
const bundle = z.object({ salt, proof, recovery: proof, wrapped: wrap, backup: wrap })
const pin = z
  .string()
  .trim()
  .regex(/^\d{6}$/)
const failed = () => fail(403, '验证失败，请检查凭据或重新登录')
async function hashes(c: C, id: string, body: z.infer<typeof bundle>) {
  return [
    body.salt,
    await mac(c, 'master:' + id, body.proof),
    await mac(c, 'recover:' + id, body.recovery),
    body.wrapped,
    body.backup,
  ]
}
async function registrationMode(c: C) {
  const settings = await sql(
    c,
    'SELECT mode FROM registration_settings WHERE id=1',
  ).first<RegistrationSettings>()
  return settings?.mode === 'public' ? 'public' : 'invite'
}
app.get('/auth/registration', async (c) => c.json({ mode: await registrationMode(c) }))
app.post('/auth/register', async (c) => {
  const b = await read(
    c,
    bundle.extend({ username, id: z.uuid(), invite: z.string().trim().max(128).optional() }),
  )
  const mode = await registrationMode(c)
  // Recheck inside the same D1 batch as account creation, even for an already-open form.
  const ops = [guard(c, 'SELECT 1 FROM registration_settings WHERE id=1 AND mode=?', mode)]
  let inviteDigest: string | undefined
  const claim = await pendingClaim(c)
  if (claim) {
    await limit(c, 'claim', c.req.header('CF-Connecting-IP') || 'local')
    if (claim.expires <= now()) return fail(403, '认领码已过期，请在部署向导中换码')
    if (!b.invite || (await digest(b.invite)) !== claim.digest) return fail(400, '管理员认领码无效')
    ops.push(
      guard(
        c,
        "SELECT 1 FROM setup_claim WHERE id=1 AND digest=? AND expires>unixepoch() AND NOT EXISTS(SELECT 1 FROM users WHERE role='admin')",
        claim.digest,
      ),
      sql(c, 'DELETE FROM setup_claim WHERE id=1'),
    )
  } else if (mode === 'public') {
    await limit(c, 'public-register', c.req.header('CF-Connecting-IP') || 'local', 10)
  } else {
    if (!b.invite) return fail(400, '当前仅限邀请注册，请输入邀请码')
    inviteDigest = await digest(b.invite)
    const validInvite =
      'SELECT 1 FROM invites WHERE digest=? AND expires>unixepoch() AND used_by IS NULL AND revoked IS NULL'
    if (!(await sql(c, validInvite, inviteDigest).first()))
      return fail(400, '邀请码无效、已过期或已被使用')
    ops.push(guard(c, validInvite, inviteDigest))
  }
  const role = claim ? 'admin' : 'user'
  ops.push(
    sql(c, 'INSERT INTO users(id,username,role,created) VALUES(?,?,?,?)', b.id, b.username, role, now()),
    sql(c, 'INSERT INTO credentials VALUES(?,?,?,?,?,?)', b.id, ...(await hashes(c, b.id, b))),
  )
  if (inviteDigest) ops.push(sql(c, 'UPDATE invites SET used_by=? WHERE digest=?', b.id, inviteDigest))
  ops.push(audit(c, b.id, mode === 'public' ? 'register-public' : 'register', b.id))
  return issue(c, b.id, 1, role === 'admin' ? 'bind' : 'full', ops)
})
app.post('/auth/login/start', async (c) => {
  const b = await read(c, z.object({ username }))
  const user = await sql(
    c,
    'SELECT salt FROM credentials JOIN users ON users.id=uid WHERE username=?',
    b.username,
  ).first<{ salt: string }>()
  return c.json({ salt: user?.salt ?? encode(decode(await mac(c, 'missing', b.username)).slice(0, 16)) })
})
type Row = { id: string; epoch: number; role: string; verifier: string; recovery: string; mfa: number }
for (const mode of ['login', 'recovery']) {
  app.post('/auth/' + mode + (mode === 'login' ? '/finish' : '/start'), async (c) => {
    const b = await read(c, z.object({ username, proof }))
    await limit(c, 'verify', b.username, 20)
    const u = await sql(
      c,
      "SELECT u.id,u.role,u.epoch,k.verifier,k.recovery, f.uid IS NOT NULL AS mfa FROM users u JOIN credentials k ON u.id=k.uid LEFT JOIN login_factors f ON u.id=f.uid WHERE u.username=? AND u.status='active'",
      b.username,
    ).first<Row>()
    const recovery = mode === 'recovery'
    const matches = await valid(
      c,
      (recovery ? 'recover:' : 'master:') + (u?.id || ''),
      b.proof,
      (recovery ? u?.recovery : u?.verifier) ?? 'A'.repeat(43),
    )
    if (!u || !matches) return failed()
    const scope = recovery
      ? u.mfa
        ? 'recover-mfa'
        : 'recover'
      : u.mfa
        ? 'mfa'
        : u.role === 'admin'
          ? 'bind'
          : 'full'
    return issue(c, u.id, u.epoch, scope)
  })
}
app.get('/session', (c) => {
  const { id, username, scope, role, mfa, autoLockMinutes } = auth(
    c,
    'bind',
    'full',
    'mfa',
    'recover-mfa',
    'recover',
  )
  return c.json({ id, username, scope, role, mfa, autoLockMinutes })
})
app.post('/security/auto-lock', async (c) => {
  const u = auth(c)
  const { autoLockMinutes } = await read(
    c,
    z.strictObject({
      autoLockMinutes: z.number().int().min(1).max(maxLockMinutes),
    }),
  )
  await c.env.DB.batch([
    current(c, u),
    sql(c, 'UPDATE users SET auto_lock_minutes=? WHERE id=?', autoLockMinutes, u.id),
  ])
  return c.json({ autoLockMinutes })
})
app.post('/auth/logout', async (c) => {
  const u = c.get('user')
  if (u) await sql(c, 'DELETE FROM sessions WHERE digest=?', u.digest).run()
  clear(c)
  return c.json({ ok: true })
})
app.get('/vault/keys', async (c) => {
  const u = auth(c, 'full', 'recover')
  const k = await sql(c, 'SELECT wrapped,backup,salt FROM credentials WHERE uid=?', u.id).first<{
    wrapped: string
    backup: string
    salt: string
  }>()
  if (!k) return failed()
  return c.json(
    u.scope === 'full'
      ? { wrapped: k.wrapped, salt: k.salt }
      : { backup: k.backup, uid: u.id, ticket: await mac(c, 'finish-recovery:' + u.id, u.digest) },
  )
})
function step(secret: string, code: string) {
  const otp = new TOTP({ secret: Secret.fromBase32(secret) })
  const timestamp = Date.now()
  const delta = otp.validate({ token: code, window: 1, timestamp })
  if (delta === null) return failed()
  return Math.floor(timestamp / 30000) + delta
}
export async function checkPin(c: C, code: string) {
  const u = auth(c, 'mfa', 'recover-mfa', 'full')
  await limit(c, 'pin', u.id)
  const f = await sql(c, 'SELECT seed FROM login_factors WHERE uid=?', u.id).first<{ seed: string }>()
  if (!f) return failed()
  const n = step(await open(await factorKey(c), f.seed, 'factor:' + u.id), code)
  const r = await sql(
    c,
    'UPDATE login_factors SET last_step=? WHERE uid=? AND seed=? AND last_step<?',
    n,
    u.id,
    f.seed,
    n,
  ).run()
  if (!r.meta.changes) return fail(403, '验证码已使用，请等下一组验证码')
}
for (const backup of [false, true]) {
  app.post('/auth/2fa/' + (backup ? 'backup' : 'verify'), async (c) => {
    const u = auth(c, 'mfa', 'recover-mfa')
    const { code } = await read(c, z.object({ code: backup ? z.string().trim().min(8).max(64) : pin }))
    const next = u.scope === 'mfa' ? 'full' : 'recover'
    const ops = [guard(c, 'SELECT 1 FROM sessions WHERE digest=?', u.digest)]
    if (backup) {
      await limit(c, 'pin', u.id)
      const hash = await mac(c, 'backup:' + u.id, code)
      const r = await sql(c, 'DELETE FROM backup_codes WHERE uid=? AND digest=?', u.id, hash).run()
      if (!r.meta.changes) return failed()
      ops.push(audit(c, u.id, 'backup-used', u.id))
    } else await checkPin(c, code)
    return issue(c, u.id, u.epoch, next, ops)
  })
}
async function reauth(c: C, value: string) {
  const u = auth(c)
  await limit(c, 'reauth', u.id, 15)
  const k = await sql(c, 'SELECT verifier FROM credentials WHERE uid=?', u.id).first<{
    verifier: string
  }>()
  if (!k || !(await valid(c, 'master:' + u.id, value, k.verifier))) return failed()
}
app.post('/security/2fa/enroll', async (c) => {
  const u = auth(c, 'bind', 'full')
  if (u.mfa) return fail(409, '已经启用验证器')
  if (u.scope === 'full') await reauth(c, (await read(c, z.object({ proof }))).proof)
  const seed = new Secret({ buffer: random(20).buffer }).base32
  const challenge = await seal(
    await factorKey(c),
    JSON.stringify({ seed, exp: now() + 300 }),
    'enroll:' + u.digest,
  )
  return c.json({ seed, challenge })
})
app.post('/security/2fa/confirm', async (c) => {
  const u = auth(c, 'bind', 'full')
  if (u.mfa) return failed()
  await limit(c, 'bind', u.id)
  const b = await read(c, z.object({ code: pin, challenge: z.string().max(600) }))
  const k = await factorKey(c)
  const data = await open(k, b.challenge, 'enroll:' + u.digest).catch(failed)
  const { seed, exp } = JSON.parse(data)
  if (exp <= now()) return fail(403, '绑定已过期，请重新开始')
  const n = step(seed, b.code)
  const codes = Array.from({ length: 8 }, () => token(12))
  const ops = [
    current(c, u),
    sql(c, 'INSERT INTO login_factors VALUES(?,?,?)', u.id, await seal(k, seed, 'factor:' + u.id), n),
    ...(await Promise.all(
      codes.map(async (code) =>
        sql(c, 'INSERT INTO backup_codes VALUES(?,?)', u.id, await mac(c, 'backup:' + u.id, code)),
      ),
    )),
    audit(c, u.id, 'enable-2fa', u.id),
    ...invalidate(c, u.id),
  ]
  await c.env.DB.batch(ops)
  clear(c)
  return c.json({ codes })
})
export const unbind = (c: C, uid: string, actor: string) => [
  sql(c, 'DELETE FROM login_factors WHERE uid=?', uid),
  sql(c, 'DELETE FROM backup_codes WHERE uid=?', uid),
  ...invalidate(c, uid),
  audit(c, actor, 'reset-2fa', uid),
]
app.post('/security/2fa/disable', async (c) => {
  const u = auth(c)
  if (u.role === 'admin') return fail(403, '管理员必须保留双因素认证')
  const b = await read(c, z.object({ proof, code: pin }))
  await reauth(c, b.proof)
  await checkPin(c, b.code)
  await c.env.DB.batch([current(c, u), ...unbind(c, u.id, u.id)])
  clear(c)
  return c.json({ ok: true })
})
for (const recovery of [true, false]) {
  app.post(recovery ? '/auth/recovery/finish' : '/security/password', async (c) => {
    const u = auth(c, recovery ? 'recover' : 'full')
    const b = await read(
      c,
      bundle.extend({
        old: proof.optional(),
        code: pin.optional(),
        uid: z.uuid().optional(),
        ticket: proof.optional(),
      }),
    )
    if (recovery) {
      // A shared cookie may have changed since the browser opened the backup.
      if (
        b.uid !== u.id ||
        !b.ticket ||
        b.ticket !== (await mac(c, 'finish-recovery:' + u.id, u.digest))
      )
        return failed()
    } else {
      await reauth(c, b.old || '')
      if (u.mfa) await checkPin(c, b.code || '')
    }
    await c.env.DB.batch([
      current(c, u),
      guard(c, 'SELECT 1 FROM sessions WHERE digest=?', u.digest),
      sql(
        c,
        'UPDATE credentials SET salt=?, verifier=?, recovery=?, wrapped=?, backup=? WHERE uid=?',
        ...(await hashes(c, u.id, b)),
        u.id,
      ),
      ...invalidate(c, u.id),
      audit(c, u.id, recovery ? 'recovery' : 'change-password', u.id),
    ])
    clear(c)
    return c.json({ ok: true })
  })
}
app.post('/security/recovery-key', async (c) => {
  const u = auth(c)
  const b = await read(c, z.object({ proof, recovery: proof, backup: wrap, code: pin.optional() }))
  await reauth(c, b.proof)
  if (u.mfa) await checkPin(c, b.code || '')
  await c.env.DB.batch([
    current(c, u),
    sql(
      c,
      'UPDATE credentials SET recovery=?,backup=? WHERE uid=?',
      await mac(c, 'recover:' + u.id, b.recovery),
      b.backup,
      u.id,
    ),
    ...invalidate(c, u.id),
    audit(c, u.id, 'rotate-recovery', u.id),
  ])
  clear(c)
  return c.json({ ok: true })
})
