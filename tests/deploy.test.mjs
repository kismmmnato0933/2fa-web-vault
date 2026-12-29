import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { material } from '../scripts/material.mjs'
import { getBundle, unpack, hash } from '../scripts/bundle.mjs'
import { planUpdate, productionOnly, verifySite } from '../scripts/deploy.mjs'
import { newer, verifyRelease } from '../shared/releases.mjs'
test('Cloudflare 一键部署可发现空的 VAULT_SECRET 声明', () => {
  // Run against both the development tree and the generated public template.
  const example = readFileSync(new URL('../.dev.vars.example', import.meta.url), 'utf8')
  assert.match(example.trim(), /^VAULT_SECRET=[ \t]*(?:#[^\r\n]*)?$/)
})
test('生成配置与换码互相独立，不含认领码原文', async () => {
  const a = await material(),
    b = await material(true)
  const parts = a.value.split('.')
  assert.match(a.value, /^vault1\.[\w-]{43}\.claim1\.[\w-]{43}\.\d{10}$/)
  assert.match(b.value, /^claim1\.[\w-]{43}\.\d{10}$/)
  assert.equal(parts[3], createHash('sha256').update(a.code).digest('base64url'))
  assert.equal(a.value.includes(a.code), false)
  assert.notEqual(parts[3], b.value.split('.')[1])
})
test('只接受确认的站点、编号、有效期和正式版本', () => {
  const site = { site: 'site', installed: '1.0.9' }
  const job = {
    id: 'ref',
    state: 'approved',
    target: '1.0.10',
    base: site.installed,
    site: 'site',
    manual: 1,
    expires: 100,
  }
  assert.equal(planUpdate(site, null, '', 9), '1.0.9')
  assert.equal(planUpdate(site, job, 'ref', 99), '1.0.10')
  assert.equal(planUpdate(site, { ...job, manual: 0 }, '', 99), '1.0.10')
  for (const patch of [
    { base: '1.0.8' },
    { expires: 99 },
    { target: '0.1.0' },
    { state: 'done' },
    { site: 'wrong' },
    { id: 'wrong' },
  ])
    assert.throws(() => planUpdate(site, { ...job, ...patch }, 'ref', 99))
  assert.throws(() => productionOnly({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'preview' }))
  assert.equal(newer('1.0.0-rc', '0.4.0'), false)
})
test('签名、包摘要、清单版本和写入路径', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const channel = { version: '1.2.3', publicKey: key }
  const files = { 'index.js': 'YQ==', 'dist/index.html': 'Yg==', 'migrations/0001_init.sql': 'Yw==' }
  const bytes = JSON.stringify(files)
  const payload = JSON.stringify({
    schema: 1,
    version: channel.version,
    digest: hash(bytes),
    compatible: true,
    notes: 'ok',
    migrations: ['0001_init.sql'],
  })
  const envelope = {
    payload,
    signature: sign('sha256', Buffer.from(payload), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64'),
  }
  const tmp = mkdtempSync(join(tmpdir(), 'vault-package-'))
  try {
    mkdirSync(join(tmp, 'distribution'))
    const f = join(tmp, 'distribution/app.json')
    writeFileSync(f, bytes)
    const pkg = await getBundle(tmp, channel, channel.version, envelope)
    unpack(tmp, pkg.files)
    assert.equal(readFileSync(join(tmp, 'index.js'), 'utf8'), 'a')
    await assert.rejects(verifyRelease({ ...envelope, payload: payload + ' ' }, key))
    writeFileSync(f, bytes + ' ')
    await assert.rejects(getBundle(tmp, channel, channel.version, envelope))
    assert.throws(() => unpack(tmp, { '../bad': 'YQ==' }))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
test('确认部署需要站点回读准确的版本和本次构建标识', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ state: 'ready', marker: 'new', version: '1.1.0' }),
  )
  for (const [version, marker, want] of [
    ['1.1.0', 'new', true],
    ['1.1.0', 'old', false],
    ['1.0.0', 'new', false],
  ])
    assert.equal(await verifySite('https://vault.example.com', version, marker, 1), want)
})
