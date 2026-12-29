import { base64urlnopad as b64 } from '@scure/base'
export const bytes = (s: string) => new TextEncoder().encode(s)
export const encode = (a: Uint8Array) => b64.encode(a)
export const decode = (s: string) => new Uint8Array(b64.decode(s))
export const random = (n = 32) => crypto.getRandomValues(new Uint8Array(n))
export const token = (n = 32) => encode(random(n))
export const aes = (key: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt'])
export async function seal(key: CryptoKey, data: string, context: string) {
  const iv = random(12)
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: bytes(context) },
    key,
    bytes(data),
  )
  return ['v1', encode(iv), encode(new Uint8Array(ct))].join('.')
}
export async function open(key: CryptoKey, box: string, context: string) {
  const [v, iv, ct, extra] = box.split('.')
  if (v !== 'v1' || !iv || !ct || extra || decode(iv).length !== 12) throw Error('无效的加密格式')
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(iv), additionalData: bytes(context) },
    key,
    decode(ct),
  )
  return new TextDecoder('utf8', { fatal: true }).decode(plain)
}
export type Credential = { proof: string; key: CryptoKey }
async function split(input: Uint8Array<ArrayBuffer>, kind: string, name: string): Promise<Credential> {
  const root = await crypto.subtle.importKey('raw', input, 'HKDF', false, ['deriveBits'])
  input.fill(0)
  const part = async (context: string) =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: bytes('vault-v1:' + name),
          info: bytes(kind + ':' + context),
        },
        root,
        256,
      ),
    )
  const key = await aes(await part('wrap'))
  return { key, proof: encode(await part('auth')) }
}
export async function master(password: string, salt: string, name: string) {
  const p = await crypto.subtle.importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: decode(salt), iterations: 600000, hash: 'SHA-256' },
    p,
    256,
  )
  return split(new Uint8Array(bits), 'password', name)
}
export function rescue(code: string, name: string) {
  if (!/^V1-[A-Za-z0-9_-]{43}$/.test(code.trim())) throw Error('请使用 V1- 开头的密码库恢复密钥')
  return split(decode(code.trim().slice(3)), 'recovery', name)
}
export async function provision(name: string, password: string, uid: string, raw = token()) {
  if (password.length < 12 || password.length > 256) throw Error('主密码长度应为 12 至 256 位')
  const salt = token(16),
    code = 'V1-' + token()
  const [login, recover] = await Promise.all([master(password, salt, name), rescue(code, name)])
  return {
    code,
    raw,
    login,
    body: {
      salt,
      proof: login.proof,
      recovery: recover.proof,
      wrapped: await seal(login.key, raw, 'master:' + uid),
      backup: await seal(recover.key, raw, 'rescue:' + uid),
    },
  }
}
export const itemAAD = (uid: string, id: string, version: number) =>
  ['vault-v1', uid, id, version].join(':')
export type WireItem = { id: string; box: string | null; version: number; updated: number }
export type Profile = {
  id: string
  username: string
  role: 'admin' | 'user'
  mfa: boolean
  autoLockMinutes: number
  scope: string
}
