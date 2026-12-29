export function configuration(value: string) {
  const match = /^vault1\.([\w-]{43})\.(claim1\.[\w-]{43}\.\d{10})$/.exec(value)
  if (!match) throw Error('configuration')
  return { key: match[1], claim: match[2] }
}
