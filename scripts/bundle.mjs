import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { source, verifyRelease } from '../shared/releases.mjs'
export const hash = (data) => createHash('sha256').update(data).digest('hex')
export async function getBundle(root, channel, version, envelope) {
  const local = version === channel.version
  const read = async (file) => {
    if (local) return readFileSync(join(root, 'distribution', file))
    const r = await fetch(source(channel, version) + file, {
      signal: AbortSignal.timeout(60000),
      redirect: 'error',
    })
    if (!r.ok) throw Error('无法下载指定版本 ' + version)
    const bytes = Buffer.from(await r.arrayBuffer())
    if (bytes.length > 16 * 1024 * 1024) throw Error('发行文件过大')
    return bytes
  }
  const release = await verifyRelease(
    envelope ?? JSON.parse(await read('stable.json')),
    channel.publicKey,
  )
  if (release.version !== version) throw Error('目标版本不一致')
  const bytes = await read('app.json')
  if (hash(bytes) !== release.digest) throw Error('发布包摘要不一致')
  const files = JSON.parse(bytes)
  if (
    !files['index.js'] ||
    !files['dist/index.html'] ||
    !release.migrations.length ||
    release.migrations.some((m) => !files['migrations/' + m])
  )
    throw Error('缺少发行文件')
  return { release, files }
}
export function unpack(dir, files) {
  for (const [name, data] of Object.entries(files)) {
    if (!/^(index\.js|dist\/(assets\/)?[\w-]+(\.[\w-]+)?|migrations\/\d{4}_[\w-]+\.sql)$/.test(name))
      throw Error('发布包路径无效')
    const dest = join(dir, name)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, Buffer.from(data, 'base64'), { flag: 'wx' })
  }
}
