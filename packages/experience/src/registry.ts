/**
 * Component registry for Generative UI / custom tool renderers.
 *
 * Framework agnostic: `C` is whatever a renderer uses as a component
 * (React component, Vue component, custom element tag, render function...).
 */
export interface ComponentRegistry<C> {
  register(type: string, component: C): () => void
  get(type: string): C | undefined
  has(type: string): boolean
  types(): string[]
  /** Resolve by exact type, then by wildcard patterns ("chart.*"), then the fallback. */
  resolve(type: string): C | undefined
}

export function createComponentRegistry<C>(initial: Record<string, C> = {}, fallback?: C): ComponentRegistry<C> {
  const map = new Map<string, C>(Object.entries(initial))
  return {
    register(type, component) {
      map.set(type, component)
      return () => {
        if (map.get(type) === component) map.delete(type)
      }
    },
    get: (type) => map.get(type),
    has: (type) => map.has(type),
    types: () => [...map.keys()],
    resolve(type) {
      const exact = map.get(type)
      if (exact) return exact
      for (const [pattern, c] of map) {
        if (pattern.endsWith('*') && type.startsWith(pattern.slice(0, -1))) return c
      }
      return fallback
    },
  }
}
