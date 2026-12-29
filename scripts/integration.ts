import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
import { material } from './material.mjs'
import { TOTP } from 'otpauth'
import { token, provision, open, aes, decode, encode, seal, itemAAD } from '../shared/crypto'

async function run() {
  const tmp = mkdtempSync(resolve('.wrangler-integration-'))
  const browserTest = process.argv.includes('--browser')
  const config = join(tmp, 'wrangler.jsonc')
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' }
  const cmd = (...args: string[]) =>
    execFileSync(
      'wrangler',
      [...args, '--config', config, '--local', '--persist-to', join(tmp, '.wrangler/local')],
      {
        env,
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    )

  let child
  try {
    const port = await new Promise<number>((r) => {
      const server = createServer().listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number }
        server.close(() => r(addr.port))
      })
    })
    const origin = 'http://127.0.0.1:' + port
    writeFileSync(
      config,
      JSON.stringify({
        name: 'vault-test',
        main: resolve('worker/index.ts'),
        ...(browserTest
          ? {
              assets: {
                directory: resolve('dist'),
                not_found_handling: 'single-page-application',
                run_worker_first: ['/api/*'],
              },
            }
          : {}),
        compatibility_date: '2026-05-01',
        d1_databases: [
          {
            binding: 'DB',
            database_name: 'test',
            database_id: '12345678-0000-0000-0000-000000000001',
            migrations_dir: resolve('migrations'),
          },
        ],
      }),
    )
    const generated = await material()
    const vars = join(tmp, '.dev.vars.local')
    writeFileSync(vars, 'VAULT_SECRET=' + generated.value, { mode: 0o600 })
    cmd('d1', 'migrations', 'apply', 'DB')
    const adminCmd = (...args: string[]) =>
      execFileSync(process.execPath, [resolve('scripts/admin.mjs'), ...args], {
        cwd: tmp,
        env,
        encoding: 'utf8',
      })
    const invite = generated.code
    assert.equal(invite.length, 43)
    child = spawn(
      'wrangler',
      [
        'dev',
        '--config',
        config,
        '--local',
        '--persist-to',
        join(tmp, '.wrangler/local'),
        '--env-file',
        vars,
        '--ip',
        '127.0.0.1',
        '--port',
        String(port),
        '--show-interactive-dev-session=false',
      ],
      { env, stdio: ['ignore', 'ignore', 'inherit'] },
    )
    const base = origin + '/api/v1'
    for (let i = 0; i < 100; i++) {
      if (await fetch(base + '/session').catch(() => false)) break
      await new Promise((r) => setTimeout(r, 150))
    }
    if (browserTest) {
      const { smoke } = await import('./smoke')
      return await smoke(origin, invite, tmp)
    }
    function client() {
      let cookie = ''
      return async function req(
        path: string,
        b?: any,
        expected = 200,
        method = b ? 'POST' : 'GET',
        version?: number,
      ) {
        const r = await fetch(base + path, {
          method,
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
            'X-Vault': '1',
            Cookie: cookie,
            ...(version ? { 'If-Match': String(version) } : {}),
          },
          body: b ? JSON.stringify(b) : undefined,
        })
        const set = r.headers.get('set-cookie')
        if (set) cookie = set.split(';')[0]
        const v = (await r.json()) as any
        assert.equal(r.status, expected, path + ' HTTP ' + r.status + ' ' + (v?.error || ''))
        if (v.scope && method === 'POST') {
          const age = set?.match(/(?:^|;\s*)Max-Age=(\d+)/i)?.[1]
          assert.equal(Number(age), v.scope === 'full' ? 1_296_000 : 300, path + ' Cookie TTL')
        }
        return v
      }
    }
    const admin = client(),
      old = client(),
      other = client(),
      first = client(),
      user = client()
    const uid = crypto.randomUUID(),
      username = 'tester',
      pw = token()
    const a = await provision(username, pw, uid)
    const registration = '/auth/registration'
    const configure = '/admin/registration'
    const guestId = crypto.randomUUID()
    const guestBody = {
      ...(await provision('visitor', token(), guestId)).body,
      username: 'visitor',
      id: guestId,
    }
    assert.deepEqual(await other(registration), { mode: 'invite' })
    await other('/auth/register', guestBody, 400)
    await other(configure, { mode: 'public' }, 401)
    const setup = await other('/setup/status')
    assert.equal(setup.state, 'claim')
    assert.equal((await other('/setup/status')).expires, setup.expires)
    await other('/auth/register', { ...guestBody, invite: token() }, 400)
    await admin('/auth/register', { ...a.body, id: uid, username, invite })
    assert.equal((await other('/setup/status')).state, 'ready')
    await other('/auth/register', { ...guestBody, invite }, 400)
    await admin('/admin/updates', undefined, 403)
    await admin(configure, { mode: 'public' }, 403)
    await admin('/vault/items', undefined, 403)
    await admin('/security/auto-lock', { autoLockMinutes: 5 }, 403)
    const challenge = await admin('/security/2fa/enroll', {})
    const totp = new TOTP({ secret: challenge.seed })
    const enrollmentCode = totp.generate()
    const { codes } = await admin('/security/2fa/confirm', { ...challenge, code: enrollmentCode })
    const login = { username, proof: a.body.proof }
    const beforeLogin = Math.floor(Date.now() / 1000)
    await admin('/auth/login/finish', login)
    await admin('/auth/2fa/backup', { code: codes[0] })
    await old('/auth/login/finish', login)
    const sessions = JSON.parse(
      cmd(
        'd1',
        'execute',
        'DB',
        '--json',
        '--command',
        'SELECT scope,expires FROM sessions ORDER BY scope',
      ).toString(),
    )[0].results
    assert.deepEqual(
      sessions.map((s: { scope: string }) => s.scope),
      ['full', 'mfa'],
    )
    for (const { scope, expires } of sessions) {
      const issued = expires - (scope === 'full' ? 1_296_000 : 300)
      assert.ok(issued >= beforeLogin && issued <= Math.floor(Date.now() / 1000), scope + ' D1 expiry')
    }
    await old('/auth/2fa/backup', { code: codes[0] }, 403)
    await old('/auth/2fa/backup', { code: codes[1] })
    const revoked = await admin('/admin/invites', { days: 1 })
    const invitePath = async (code: string) =>
      '/admin/invites/' +
      encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))))
    await admin(await invitePath(revoked.code), {}, 200, 'DELETE')
    await admin(await invitePath(revoked.code), {}, 409, 'DELETE')
    const race = await admin('/admin/invites', { days: 1 })
    const attempts = await Promise.all(
      ['racer1', 'racer2'].map(async (username) => {
        const id = crypto.randomUUID(),
          record = await provision(username, token(), id)
        return { username, id, invite: race.code, ...record.body }
      }),
    )
    const statuses = await Promise.all(
      attempts.map((b) =>
        fetch(base + '/auth/register', {
          method: 'POST',
          headers: { Origin: origin, 'X-Vault': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify(b),
        }).then((r) => r.status),
      ),
    )
    assert.equal(statuses.filter((status) => status === 200).length, 1)
    assert.equal((await admin('/admin/users')).length, 2)
    await admin(await invitePath(race.code), {}, 409, 'DELETE')
    assert.equal(
      (await admin('/admin/audit')).filter((v: { action: string }) => v.action === 'revoke-invite')
        .length,
      1,
    )
    const inv = await admin('/admin/invites', { days: 1 })
    await admin(configure, { mode: 'public' }, 400)
    await admin(configure, { mode: 'open', code: totp.generate() }, 400)
    await admin(configure, { mode: 'public', code: enrollmentCode }, 403)
    assert.deepEqual(await other(registration), { mode: 'invite' })
    // Advance between independent sensitive actions in the disposable local D1 fixture.
    const nextPin = () => {
      cmd('d1', 'execute', 'DB', '--command', 'UPDATE login_factors SET last_step=0')
      return totp.generate()
    }
    await admin(configure, { mode: 'public', code: nextPin() })
    assert.deepEqual(await other(registration), { mode: 'public' })
    await other('/auth/register', { ...guestBody, role: 'admin' })
    assert.equal((await other('/session')).role, 'user')
    await other(configure, { mode: 'invite', code: totp.generate() }, 403)
    const guest2 = client()
    await guest2('/auth/register', {
      ...guestBody,
      id: crypto.randomUUID(),
      username: 'visitor2',
      invite: inv.code,
    })
    assert.equal((await guest2('/session')).role, 'user')
    await admin(configure, { mode: 'invite', code: nextPin() })
    assert.deepEqual(await other(registration), { mode: 'invite' })
    await other('/auth/register', { ...guestBody, id: crypto.randomUUID(), username: 'visitor3' }, 400)
    assert.equal((await other('/session')).id, guestId)
    const audit = await admin('/admin/audit')
    assert.deepEqual(
      audit
        .filter((x: { action: string }) => x.action.startsWith('registration-'))
        .map((x: { action: string }) => x.action),
      ['registration-invite', 'registration-public'],
    )
    console.log('OK · 注册方式默认值、权限、动态码、公开注册、切回邀请注册和安全记录')
    const id = crypto.randomUUID(),
      u = await provision('member', pw, id)
    await user('/auth/register', { ...u.body, username: 'member', id, invite: inv.code })
    await other(
      '/auth/register',
      { ...u.body, username: 'second', id: crypto.randomUUID(), invite: inv.code },
      400,
    )
    await user('/admin/users', undefined, 403)
    await user('/admin/updates', undefined, 403)
    await other('/admin/updates/confirm', {}, 403)
    assert.ok((await admin('/admin/updates')).version)
    assert.equal((await user('/session')).autoLockMinutes, 15)
    for (const invalid of [0, -1, 1441, 1.5, '60', null]) {
      await user('/security/auto-lock', { autoLockMinutes: invalid }, 400)
    }
    await user('/security/auto-lock', { autoLockMinutes: 5, uid }, 400)
    await user('/security/auto-lock', { autoLockMinutes: 1440 })
    assert.equal((await user('/session')).autoLockMinutes, 1440)
    assert.equal((await admin('/session')).autoLockMinutes, 15)
    console.log('OK · 自动锁定权限、默认值、输入范围和账号隔离')
    const itemId = crypto.randomUUID(),
      key = await aes(decode(u.raw))
    const entry = { id: itemId, box: await seal(key, 'sample', itemAAD(id, itemId, 1)) }
    await user('/vault/items/batch', [entry])
    await user('/vault/items/batch', [entry])
    assert.equal((await user('/vault/items')).items.length, 1)
    await admin('/vault/items/' + itemId, undefined, 404)
    const edit = { box: await seal(key, 'updated', itemAAD(id, itemId, 2)) }
    await user('/vault/items/' + itemId, edit, 200, 'PUT', 1)
    await user('/vault/items/' + itemId, edit, 412, 'PUT', 1)
    await first('/auth/recovery/start', { username: 'member', proof: u.body.recovery })
    await first('/vault/items', undefined, 403)
    const fresh = await provision('member', token(), id, u.raw)
    const previous = await first('/vault/keys')
    await first('/auth/recovery/start', { username: 'member', proof: u.body.recovery })
    const { ticket } = await first('/vault/keys')
    await first('/auth/recovery/finish', fresh.body, 403)
    await first('/auth/recovery/finish', { ...fresh.body, uid: id, ticket: previous.ticket }, 403)
    await first('/auth/recovery/finish', { ...fresh.body, uid, ticket }, 403)
    await first('/auth/recovery/finish', { ...fresh.body, uid: id, ticket })
    await first('/auth/recovery/finish', { ...fresh.body, uid: id, ticket }, 401)
    await user('/session', undefined, 401)
    await user('/auth/login/finish', { username: 'member', proof: fresh.body.proof })
    assert.equal((await user('/session')).autoLockMinutes, 1440)
    const raw = await open(fresh.login.key, (await user('/vault/keys')).wrapped, 'master:' + id)
    assert.equal(
      await open(
        await aes(decode(raw)),
        (await user('/vault/items')).items[0].box,
        itemAAD(id, itemId, 2),
      ),
      'updated',
    )
    await user('/vault/items/' + itemId, {}, 200, 'DELETE', 2)
    assert.equal((await user('/vault/items')).items.length, 0)
    assert.equal((await user('/vault/items/batch', [entry])).results[0].error, 'conflict')
    const m = await user('/security/2fa/enroll', { proof: fresh.body.proof })
    await user('/security/2fa/confirm', {
      challenge: m.challenge,
      code: new TOTP({ secret: m.seed }).generate(),
    })
    await admin('/admin/users/' + id + '/reset-2fa', {
      code: totp.generate({ timestamp: Date.now() + 30000 }),
    })
    assert.equal(
      (await user('/auth/login/finish', { username: 'member', proof: fresh.body.proof })).scope,
      'full',
    )
    adminCmd('reset-2fa', '--local', 'tester')
    await old('/session', undefined, 401)
    assert.equal((await admin('/auth/login/finish', login)).scope, 'bind')
    await admin('/admin/users', undefined, 403)
    console.log('OK · 邀请、登录、备用码、隔离、加密、冲突、恢复、重试、管理员重绑')
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM')
      await new Promise((r) => child!.once('exit', r))
    }
    rmSync(tmp, { recursive: true, force: true })
  }
}
await run()
