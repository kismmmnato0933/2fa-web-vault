export const defaultLockMinutes = 15
export const maxLockMinutes = 24 * 60

export function validLockMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxLockMinutes
}

export function idleLimitMs(minutes: number | undefined, authenticating: boolean) {
  const limit = validLockMinutes(minutes) ? minutes : defaultLockMinutes
  return (authenticating ? Math.min(5, limit) : limit) * 60_000
}
