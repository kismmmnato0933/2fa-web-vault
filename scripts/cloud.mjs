import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
const require = createRequire(import.meta.url)
const executable = resolve(dirname(require.resolve('wrangler/package.json')), 'bin/wrangler.js')
export function cloud(dir) {
  function run(args, interactive = false) {
    const r = spawnSync(process.execPath, [executable, ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: interactive ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...process.env,
        WRANGLER_HIDE_BANNER: 'true',
        WRANGLER_SEND_METRICS: 'false',
        CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
        NO_COLOR: '1',
      },
    })
    if (r.status !== 0) {
      const msg = (r.stderr || '') + (r.stdout || '')
      const tag = msg.match(/(?:code: |"code":\s*)(\d+)/i)?.[1]
      const err = new Error(
        'Wrangler ' +
          args
            .slice(0, 2)
            .map((x) => (x.startsWith('-') ? '' : x))
            .join(' ') +
          ' 未完成' +
          (tag ? '，错误码 ' + tag : '') +
          '。请核对账号、资源及权限，检查 Wrangler 日志。',
      )
      err.tag = tag
      throw err
    }
    return r.stdout || ''
  }
  const json = (...args) => JSON.parse(run([...args, '--json']))
  const query = (q) => json('d1', 'execute', 'DB', '--remote', '--command', q).at(-1).results
  return { run, json, query }
}
