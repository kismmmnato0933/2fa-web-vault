import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BinaryWriter } from '@bufbuild/protobuf/wire'
import { base32 } from '@scure/base'
import {
  generateCode,
  parseOtp,
  password,
  parseRecords,
  migration,
  backupVolumes,
} from '../shared/tools'
import { master, provision, token, aes, open, decode, seal, rescue, itemAAD } from '../shared/crypto'

const key = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
test('2FA 分卷备份按文件字节与条数限制往返', () => {
  for (const size of [500, 501]) {
    const rows = Array.from({ length: size }, (_, i) => parseOtp(key, { account: String(i) }))
    const parts = backupVolumes(rows)
    assert.equal(parts.length, size === 500 ? 1 : 2)
    assert.deepEqual(
      parts.flatMap((s) => parseRecords(s, 'json').map((x) => x.otp)),
      rows,
    )
  }
  const big = parseOtp('A'.repeat(1024), { issuer: '\u0001'.repeat(200), account: '\u0002'.repeat(200) })
  for (const part of backupVolumes(Array(1001).fill(big))) assert.ok(Buffer.byteLength(part) <= 2000000)
})
test('RFC 6238 附录 B，三个算法和前导零', () => {
  const secret = '1234567890'.repeat(7)
  for (const [algorithm, len, want] of [
    ['SHA1', 20, '94287082'],
    ['SHA256', 32, '46119246'],
    ['SHA512', 64, '90693936'],
  ] as const) {
    const o = parseOtp(base32.encode(new TextEncoder().encode(secret.slice(0, len))), {
      algorithm,
      digits: 8,
    })
    assert.equal(generateCode(o, 59000), want)
  }
  assert.equal(generateCode(parseOtp(key, { digits: 8 }), 1111111109000), '07081804')
})
test('解析链接与批量格式，错误行不覆盖正常结果', () => {
  const uri =
    'otpauth://totp/Studio:alice%40example.com?secret=' + key + '&period=60&digits=8&algorithm=SHA256'
  const o = parseOtp(uri)
  assert.deepEqual(
    [o.account, o.issuer, o.algorithm, o.digits, o.period],
    ['alice@example.com', 'Studio', 'SHA256', 8, 60],
  )
  const r = parseRecords([key, uri, 'otpauth://hotp/X?secret=' + key, 'bad!'].join('\n'))
  assert.equal(r[0].otp?.secret, key)
  assert.deepEqual(r[1].otp, o)
  assert.ok(r[2].error && r[3].error)
  assert.deepEqual(parseRecords(JSON.stringify({ version: 1, items: [o] }), 'json')[0].otp, o)
  assert.deepEqual(
    parseRecords(
      'issuer,account,secret,algorithm,digits,period\nStudio,alice@example.com,' + key + ',SHA256,8,60',
      'csv',
    )[0].otp,
    o,
  )
  assert.throws(() => parseOtp(uri.replace('60', '0')))
  assert.throws(() => parseRecords('[]', 'json'))
  assert.throws(() => parseRecords((key + '\n').repeat(501)))
})
test('合成 Google 迁移码保留批次、服务、账号与算法', () => {
  const entry = new BinaryWriter()
    .tag(1, 2)
    .bytes(base32.decode(key))
    .tag(2, 2)
    .string('Example:demo')
    .tag(3, 2)
    .string('Example')
    .tag(4, 0)
    .uint32(2)
    .tag(5, 0)
    .uint32(2)
    .tag(6, 0)
    .uint32(2)
    .finish()
  for (const index of [1, 0]) {
    const w = new BinaryWriter()
      .tag(1, 2)
      .bytes(entry)
      .tag(2, 0)
      .uint32(1)
      .tag(3, 0)
      .uint32(2)
      .tag(4, 0)
      .uint32(index)
      .tag(5, 0)
      .int32(77)
    const r = migration(
      'otpauth-migration://offline?data=' +
        encodeURIComponent(Buffer.from(w.finish()).toString('base64')),
    )
    assert.deepEqual([r.index, r.size, r.batch], [index, 2, 77])
    assert.deepEqual(
      r.rows[0].otp,
      parseOtp(key, { issuer: 'Example', account: 'demo', digits: 8, algorithm: 'SHA256' }),
    )
  }
})
test('生成密码长度与选定字符集', () => {
  for (let i = 0; i < 30; i++) {
    const v = password(20, [true, true, true, true], true)
    assert.equal(v.length, 20)
    for (const re of [/[A-Z]/, /[a-z]/, /\d/, /[^a-zA-Z0-9]/]) assert.match(v, re)
    assert.doesNotMatch(v, /[Il1O0o]/)
  }
  assert.throws(() => password(8, [], false))
})
test('主密码和恢复密钥均可解锁，错密钥、跨用户或版本变化均拒绝', async () => {
  const name = 'demo',
    id = crypto.randomUUID(),
    pw = token()
  const p = await provision(name, pw, id)
  const login = await master(pw, p.body.salt, name)
  const recovery = await rescue(p.code, name)
  assert.equal(await open(login.key, p.body.wrapped, 'master:' + id), p.raw)
  assert.equal(await open(recovery.key, p.body.backup, 'rescue:' + id), p.raw)
  await assert.rejects(
    open((await master(token(), p.body.salt, name)).key, p.body.wrapped, 'master:' + id),
  )
  const k = await aes(decode(p.raw)),
    context = itemAAD(id, 'item', 2)
  const box = await seal(k, 'secret', context)
  assert.notEqual(await seal(k, 'secret', context), box)
  assert.equal(await open(k, box, context), 'secret')
  await assert.rejects(open(k, box, itemAAD('other', 'item', 2)))
  await assert.rejects(open(k, box, itemAAD(id, 'item', 1)))
  await assert.rejects(
    open(k, box.slice(0, -2) + (box.at(-2) === 'A' ? 'B' : 'A') + box.at(-1), context),
  )
})
