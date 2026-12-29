import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, sign } from 'node:crypto'
import { TOTP } from 'otpauth'
import app from '../worker/index.ts'
import { token, provision } from '../shared/crypto.ts'
import { material } from '../scripts/material.mjs'
import { deploy, channel } from '../scripts/deploy.mjs'
import { releaseChannel as config } from '../worker/updates.ts'
import { hash } from '../scripts/bundle.mjs'

// Exercise real application handlers and SQL with a disposable SQLite database.
// The only simulated boundaries are Cloudflare's SDK, the public release host and a build trigger.
function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  for (const m of readdirSync('migrations').sort()) db.exec(readFileSync('migrations/' + m, 'utf8'))
  const DB = {
    prepare: (q) => ({
      bind: (...args) => {
        const all = () => db.prepare(q).all(...args)
        return {
          first: () => all()[0],
          all: () => ({ results: all() }),
          run: () => ({ meta: db.prepare(q).run(...args) }),
        }
      },
    }),
    batch: (items) => {
      db.exec('BEGIN')
      try {
        const r = items.map((x) => x.all())
        db.exec('COMMIT')
        return r
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
  }
  const env = { DB }
  let cookie = ''
  async function call(path, body, status = 200) {
    const origin = 'https://vault.example.com'
    const r = await app.request(
      origin + '/api/v1' + path,
      {
        method: body ? 'POST' : 'GET',
        headers: { origin, cookie, 'content-type': 'application/json', 'x-vault': '1' },
        body: body ? JSON.stringify(body) : undefined,
      },
      env,
    )
    if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]
    const v = await r.json()
    assert.equal(r.status, status, path + ' ' + (v.error || ''))
    return v
  }
  return { db, env, call }
}
test('仅接受完整部署配置，普通邀请必须有签发人', async (t) => {
  const { db, call, env } = fixture(t)
  env.VAULT_SECRET = token()
  assert.equal((await call('/setup/status', undefined, 503)).state, 'secret')
  assert.throws(
    () => db.exec("INSERT INTO invites(digest,expires,created) VALUES('test',1,1)"),
    /NOT NULL constraint failed: invites.issuer/,
  )
})
test('过期换码、防止恢复已失效的认领码和一次性认领', async (t) => {
  const { db, call, env } = fixture(t)
  const a = await material(),
    b = await material(true)
  env.VAULT_SECRET = a.value
  assert.equal((await call('/setup/status')).state, 'claim')
  db.exec('UPDATE setup_claim SET expires=0')
  assert.equal((await call('/setup/status')).state, 'expired')
  env.VAULT_BOOTSTRAP = b.value
  assert.equal((await call('/setup/status')).state, 'claim')
  delete env.VAULT_BOOTSTRAP
  await call('/setup/status', undefined, 503)
  env.VAULT_BOOTSTRAP = b.value
  const id = crypto.randomUUID(),
    data = await provision('owner', token(), id)
  const body = { id, username: 'owner', ...data.body }
  await call('/auth/register', { ...body, invite: a.code }, 400)
  const claim = async () =>
    app.request(
      'https://vault.example.com/api/v1/auth/register',
      {
        method: 'POST',
        headers: {
          origin: 'https://vault.example.com',
          'content-type': 'application/json',
          'x-vault': '1',
        },
        body: JSON.stringify({ ...body, invite: b.code }),
      },
      env,
    )
  const results = await Promise.all([claim(), claim()])
  assert.equal(results.filter((x) => x.status === 200).length, 1)
  assert.equal((await call('/setup/status')).state, 'ready')
  assert.equal(db.prepare('SELECT count(*) n FROM users').get().n, 1)
})
test('签名更新、管理员确认、构建故障、手动重试与重复触发', async (t) => {
  const { db, call, env } = fixture(t)
  const dir = mkdtempSync(join(tmpdir(), 'vault-update-'))
  const before = [{ ...config }, { ...channel }]
  t.after(() => {
    Object.assign(config, before[0])
    Object.assign(channel, before[1])
    rmSync(dir, { recursive: true, force: true })
  })
  const a = await material()
  env.VAULT_SECRET = a.value
  const id = crypto.randomUUID(),
    user = await provision('owner', token(), id)
  await call('/auth/register', { ...user.body, id, username: 'owner', invite: a.code })
  const challenge = await call('/security/2fa/enroll', {})
  const totp = new TOTP({ secret: challenge.seed })
  const { codes } = await call('/security/2fa/confirm', { ...challenge, code: totp.generate() })
  await call('/auth/login/finish', { username: 'owner', proof: user.body.proof })
  await call('/auth/2fa/backup', { code: codes[0] })
  const record = token()
  db.prepare('INSERT INTO vault_items VALUES(?,?,1,?,1)').run(id, 'record', record)
  db.exec("UPDATE installation SET installed='1.0.0', worker='example'")
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  config.publicKey = channel.publicKey = publicKey
    .export({ type: 'spki', format: 'der' })
    .toString('base64')
  config.version = channel.version = '1.0.0'
  const bytes = JSON.stringify({
    'index.js': 'YQ==',
    'dist/index.html': 'Yg==',
    'migrations/0001_init.sql': 'Yw==',
  })
  const m = {
    schema: 1,
    version: '1.1.0',
    digest: hash(bytes),
    notes: 'test',
    migrations: ['0001_init.sql'],
    compatible: true,
  }
  const payload = JSON.stringify(m)
  const envelope = {
    payload,
    signature: sign('sha256', Buffer.from(payload), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64'),
  }
  let marker,
    hooks = 0,
    uploads = 0
  env.VAULT_DEPLOY_HOOK =
    'https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/' + crypto.randomUUID()
  let redirected = true
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === env.VAULT_DEPLOY_HOOK) {
      assert.equal(init.redirect, 'manual')
      hooks++
      return Response.json({ ok: true })
    }
    if (url.endsWith('/stable.json')) {
      assert.equal(init.redirect, 'manual')
      if (redirected) return Response.redirect('https://example.invalid/', 302)
      return Response.json(envelope)
    }
    if (url.endsWith('/v1.1.0/distribution/app.json')) return new Response(bytes)
    if (url.endsWith('/setup/status'))
      return Response.json({ state: 'ready', version: m.version, marker })
    throw Error('Unexpected network request')
  })
  const api = '/admin/updates'
  assert.match((await call(api)).warning, /清单/)
  redirected = false
  const pending = await call(api)
  assert.equal(pending.latest?.version, m.version, pending.warning)
  assert.equal(hooks, 0)
  const approve = async (manual) => {
    db.exec('UPDATE login_factors SET last_step=0')
    return call(api + '/confirm', {
      code: totp.generate(),
      manual,
      version: m.version,
      digest: m.digest,
    })
  }
  const first = await approve(false)
  assert.ok(first.submitted)
  assert.equal(hooks, 1)
  writeFileSync(
    join(dir, 'wrangler.jsonc'),
    JSON.stringify({
      name: 'example',
      main: 'index.js',
      compatibility_date: '2026-05-01',
      d1_databases: [{ binding: 'DB', database_id: crypto.randomUUID() }],
    }),
  )
  let fail = true
  const provider = (stage) => ({
    query: (q) => db.prepare(q).all(),
    json: () => ({ bookmark: 'test-point' }),
    run: (args) => {
      if (args[0] === 'd1' && fail) throw Error('migration interrupted')
      if (args[0] === 'deploy' && !args.includes('--dry-run')) {
        uploads++
        marker = JSON.parse(readFileSync(join(stage, 'wrangler.jsonc'))).vars.VAULT_BUILD
        return 'https://example.demo.workers.dev'
      }
    },
  })
  await assert.rejects(deploy(dir, {}, provider), /migration interrupted/)
  assert.equal(uploads, 0)
  assert.equal((await call(api)).job.state, 'failed')
  const second = await approve(true)
  assert.equal(hooks, 1)
  await assert.rejects(deploy(dir, {}, provider), /编号/)
  writeFileSync(join(dir, 'update-request.txt'), second.id)
  fail = false
  const results = await Promise.allSettled([deploy(dir, {}, provider), deploy(dir, {}, provider)])
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal(uploads, 1)
  assert.equal(db.prepare('SELECT installed FROM installation').get().installed, '1.1.0')
  assert.equal((await call(api)).job.state, 'done')
  assert.equal(db.prepare('SELECT box FROM vault_items').get().box, record)
})
