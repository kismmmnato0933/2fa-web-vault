// The Worker and the installer pin the same public key and verify the exact signed text.
const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const valid = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/
export function newer(next, base) {
  if (!valid.test(next) || !valid.test(base)) return false
  const rank = (v) => v.split('.').reduce((a, n) => a * 1000000n + BigInt(n), 0n)
  return rank(next) > rank(base)
}
export async function verifyRelease(envelope, key) {
  const { payload, signature } = envelope
  if (!key || typeof payload !== 'string' || payload.length > 12000 || typeof signature !== 'string')
    throw Error('无效发布清单')
  const pub = await crypto.subtle.importKey(
    'spki',
    decode(key),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  )
  if (
    !(await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pub,
      decode(signature),
      new TextEncoder().encode(payload),
    ))
  )
    throw Error('发布签名校验失败')
  const m = JSON.parse(payload)
  if (
    m.schema !== 1 ||
    !valid.test(m.version) ||
    !/^[a-f0-9]{64}$/.test(m.digest) ||
    typeof m.notes !== 'string' ||
    !Array.isArray(m.migrations) ||
    m.migrations.some((x) => !/^\d{4}_[\w-]+\.sql$/.test(x)) ||
    m.compatible !== true
  )
    throw Error('需要人工检查版本兼容性')
  return m
}
export function source(channel, version) {
  if (!/^[\w-]+\/[\w.-]+$/.test(channel.repository) || (version && !valid.test(version)))
    throw Error('发布源配置无效')
  return (
    'https://raw.githubusercontent.com/' +
    channel.repository +
    '/' +
    (version ? 'v' + version : 'main') +
    '/distribution/'
  )
}
