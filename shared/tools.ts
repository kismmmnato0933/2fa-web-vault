import { TOTP, Secret } from 'otpauth'
import { base32 } from '@scure/base'
import { BinaryReader } from '@bufbuild/protobuf/wire'
import Papa from 'papaparse'
import { z } from 'zod'

const line = z.string().trim().max(200)
export const account = z.object({
  kind: z.literal('account'),
  title: line.min(1),
  username: line,
  password: z.string().max(2048),
  url: z.string().max(2048),
  notes: z.string().max(5000),
  category: line,
  otpId: z.union([z.uuid(), z.literal('')]),
})
export const otp = z.object({
  kind: z.literal('otp'),
  issuer: line,
  account: line,
  secret: z
    .string()
    .min(2)
    .max(1024)
    .regex(/^[A-Z2-7]+$/),
  algorithm: z.enum(['SHA1', 'SHA256', 'SHA512']),
  digits: z.union([z.literal(6), z.literal(8)]),
  period: z.number().int().min(1).max(86400),
})
export const recordSchema = z.discriminatedUnion('kind', [account, otp])
export type Account = z.infer<typeof account>
export type Otp = z.infer<typeof otp>
export type Entry = z.infer<typeof recordSchema>
export type RecordItem = Entry & { id: string; version: number; updated: number }
export function parseOtp(value: string, fields: Partial<Otp> = {}): Otp {
  let secret = value.trim()
  if (/^otpauth:/i.test(secret)) {
    const u = new URL(secret)
    if (u.hostname !== 'totp') throw Error('仅支持时间型 TOTP')
    const label = decodeURIComponent(u.pathname.slice(1))
    const sep = label.indexOf(':')
    const p = u.searchParams
    fields = {
      issuer: p.get('issuer') || (sep > 0 ? label.slice(0, sep) : ''),
      account: label.slice(sep + 1),
      algorithm: (p.get('algorithm') || 'SHA1') as Otp['algorithm'],
      digits: Number(p.get('digits') || 6) as 6 | 8,
      period: Number(p.get('period') || 30),
    }
    secret = p.get('secret') || ''
  }
  secret = secret.replace(/\s/g, '').replace(/=+$/, '').toUpperCase()
  try {
    if (!/^[A-Z2-7]{2,1024}$/.test(secret) || !Secret.fromBase32(secret).bytes.length) throw Error()
    if (secret !== Secret.fromBase32(secret).base32) throw Error()
  } catch {
    throw Error('Base32 密钥格式有误')
  }
  const r = otp.safeParse({
    kind: 'otp',
    secret,
    issuer: fields.issuer || '',
    account: fields.account || '',
    algorithm: (fields.algorithm || 'SHA1').toUpperCase().replace('-', ''),
    digits: Number(fields.digits ?? 6),
    period: Number(fields.period ?? 30),
  })
  if (!r.success) throw Error('请检查算法、位数、周期或标签')
  return r.data
}
export function generateCode(o: Otp, timestamp = Date.now()) {
  return new TOTP({ ...o, label: o.account, secret: Secret.fromBase32(o.secret) }).generate({
    timestamp,
  })
}
export type Preview = { otp?: Otp; error?: string; line: number }
function preview(line: number, parse: () => Otp): Preview {
  try {
    return { otp: parse(), line }
  } catch (e) {
    return {
      line,
      error:
        e instanceof Error && /^(请检查|Base32|仅支持|迁移记录)/.test(e.message)
          ? e.message
          : '内容无法识别',
    }
  }
}
// Reserve room for the envelope and part counters. Measure UTF-8, not UTF-16 code units.
export function backupVolumes(entries: Otp[]) {
  const enc = new TextEncoder()
  const groups: Otp[][] = []
  let size = 0
  for (const entry of entries) {
    const o = otp.parse(entry)
    const bytes = enc.encode(JSON.stringify(o)).length + 1
    if (!groups.length || groups.at(-1)!.length >= 500 || size + bytes > 1999800) {
      groups.push([])
      size = 0
    }
    groups.at(-1)!.push(o)
    size += bytes
  }
  return groups.map((items, i) =>
    JSON.stringify({ version: 1, part: i + 1, parts: groups.length, total: entries.length, items }),
  )
}
export function parseRecords(text: string, format = 'txt'): Preview[] {
  if (text.length > 2000000) throw Error('文件过大，单次最多 2 MB')
  let rows: Partial<Otp>[]
  if (format === 'json') {
    let data
    try {
      data = JSON.parse(text)
    } catch {
      throw Error('JSON 文件格式无效')
    }
    if (data?.version !== 1 || !Array.isArray(data.items)) throw Error('只支持本系统版本 1 的 2FA 备份')
    rows = data.items
  } else if (format === 'csv') {
    const r = Papa.parse<Partial<Otp>>(text, {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: (h) => h.trim().toLowerCase(),
      delimiter: ',',
      preview: 501,
    })
    if (!r.meta.fields?.includes('secret') || r.errors.length)
      throw Error('CSV 需要 secret 列，且各行列数须一致')
    rows = r.data
  } else
    rows = text
      .trim()
      .split(/\r?\n/, 501)
      .map((secret) => ({ secret }))
  if (rows.length > 500) throw Error('请分批导入，每批最多 500 行')
  return rows
    .map((row, i) => preview(i + (format === 'csv' ? 2 : 1), () => parseOtp(row.secret || '', row)))
    .filter((r) => format !== 'txt' || rows[r.line - 1].secret?.trim())
}
function parameter(data: Uint8Array): Otp {
  const r = new BinaryReader(data)
  let key = '',
    name = '',
    issuer = '',
    algo = 0,
    digits = 0,
    type = 0
  while (r.pos < r.len) {
    const [n, t] = r.tag()
    if (n === 1) key = base32.encode(r.bytes())
    else if (n === 2) name = r.string()
    else if (n === 3) issuer = r.string()
    else if (n === 4) algo = r.uint32()
    else if (n === 5) digits = r.uint32()
    else if (n === 6) type = r.uint32()
    else r.skip(t, n)
  }
  if (type !== 2) throw Error('仅支持时间型 TOTP')
  if (algo > 3 || digits > 2) throw Error('迁移记录的参数不受支持')
  return parseOtp(key, {
    issuer,
    account: issuer && name.startsWith(issuer + ':') ? name.slice(issuer.length + 1) : name,
    algorithm: (['SHA1', 'SHA1', 'SHA256', 'SHA512'] as const)[algo],
    digits: digits === 2 ? 8 : 6,
  })
}
export function migration(value: string) {
  const u = new URL(value)
  if (u.protocol !== 'otpauth-migration:' || u.hostname !== 'offline') throw Error('迁移码格式有误')
  const r = new BinaryReader(
    Uint8Array.from(atob((u.searchParams.get('data') || '').replaceAll(' ', '+')), (c) =>
      c.charCodeAt(0),
    ),
  )
  const rows: Preview[] = []
  let version = 0,
    size = 1,
    index = 0,
    batch = 0
  while (r.pos < r.len) {
    const [n, t] = r.tag()
    if (n === 1) {
      const data = r.bytes()
      rows.push(preview(rows.length + 1, () => parameter(data)))
    } else if (n === 2) version = r.uint32()
    else if (n === 3) size = r.uint32()
    else if (n === 4) index = r.uint32()
    else if (n === 5) batch = r.int32()
    else r.skip(t, n)
  }
  if (!rows.length || version > 1 || index >= size || size > 100 || rows.length > 500)
    throw Error('不支持此迁移码')
  return { rows, size, index, batch }
}
const sets = [
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  'abcdefghijklmnopqrstuvwxyz',
  '0123456789',
  '!@#$%^&*()-_=+[]{}:,.?',
]
function pick(n: number) {
  const a = new Uint32Array(1)
  do crypto.getRandomValues(a)
  while (a[0] >= 2 ** 32 - (2 ** 32 % n))
  return a[0] % n
}
export function password(length: number, selected: boolean[], exclude: boolean) {
  const groups = sets
    .filter((_, i) => selected[i])
    .map((s) => (exclude ? s.replace(/[Il1O0o]/g, '') : s))
  if (!groups.length || length < groups.length || length > 128 || !Number.isInteger(length))
    throw Error('请选择字符类型并检查密码长度')
  const chars = groups.join('')
  const out = groups.map((s) => s[pick(s.length)])
  while (out.length < length) out.push(chars[pick(chars.length)])
  for (let i = out.length - 1; i > 0; i--) {
    const j = pick(i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out.join('')
}
