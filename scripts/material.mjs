// Also embedded verbatim in the offline wizard. Web Crypto only.
export async function material(replace = false) {
  const encode = (a) =>
    btoa(String.fromCharCode(...a))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '')
  const random = () => encode(crypto.getRandomValues(new Uint8Array(32)))
  const code = random()
  const digest = encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))),
  )
  const claim = ['claim1', digest, Math.floor(Date.now() / 1000)].join('.')
  return { code, value: replace ? claim : 'vault1.' + random() + '.' + claim }
}
