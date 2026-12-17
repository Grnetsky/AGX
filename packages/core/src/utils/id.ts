let counter = 0

/**
 * Generates a reasonably unique id without depending on any platform API.
 * Uses `crypto.randomUUID` when available (browser, Node >= 19, RN with polyfill).
 */
export function generateId(prefix = 'agx'): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c && typeof c.randomUUID === 'function') {
    return `${prefix}_${c.randomUUID().replace(/-/g, '').slice(0, 20)}`
  }
  counter = (counter + 1) % 0xffffff
  const rand = Math.random().toString(36).slice(2, 10)
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${rand}`
}
