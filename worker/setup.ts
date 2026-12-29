import channel from '../shared/channel.json'
import { app, now, sql, type C } from './common'

import { configuration } from './config'
export async function pendingClaim(c: C) {
  const { claim } = configuration(c.env.VAULT_SECRET)
  const replacement = c.env.VAULT_BOOTSTRAP
  if (await sql(c, "SELECT 1 FROM users WHERE role='admin'").first()) return null
  const m = /^claim1\.([\w-]{43})\.(\d{10})$/.exec(replacement || claim)
  if (!m || Number(m[2]) > now() + 300) throw Error('configuration')
  const issued = Number(m[2])
  // A newer replacement invalidates the previous value even across Worker rollbacks.
  const readClaim = () =>
    sql(c, 'SELECT * FROM setup_claim WHERE id=1').first<{
      digest: string
      issued: number
      expires: number
      replaced: number
    }>()
  let row = await readClaim()
  if (!row || (replacement && (!row.replaced || issued > row.issued))) {
    await sql(
      c,
      `INSERT INTO setup_claim VALUES(1,?,?,min(unixepoch()+1800,?),?)
 ON CONFLICT(id) DO UPDATE SET digest=excluded.digest,issued=excluded.issued,
 expires=excluded.expires,replaced=1 WHERE excluded.replaced=1 AND
 (setup_claim.replaced=0 OR excluded.issued>setup_claim.issued)`,
      m[1],
      issued,
      issued + 86400,
      replacement ? 1 : 0,
    ).run()
    row = await readClaim()
  }
  if (!row || row.digest !== m[1] || row.replaced !== Number(!!replacement)) throw Error('replacement')
  return row
}
app.get('/setup/status', async (c) => {
  try {
    configuration(c.env.VAULT_SECRET)
    if (!c.env.DB) return c.json({ state: 'database' }, 503)
    if (!(await sql(c, 'SELECT site FROM installation WHERE id=1').first()))
      return c.json({ state: 'database' }, 503)
    const row = await pendingClaim(c)
    return c.json({
      marker: c.env.VAULT_BUILD,
      version: channel.version,
      state: row ? (row.expires <= now() ? 'expired' : 'claim') : 'ready',
      expires: row?.expires,
    })
  } catch (e) {
    const error = e instanceof Error ? e.message : ''
    return c.json(
      { state: error === 'configuration' ? 'secret' : error === 'replacement' ? 'expired' : 'database' },
      503,
    )
  }
})
