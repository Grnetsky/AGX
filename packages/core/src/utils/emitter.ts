export type Listener<T extends unknown[]> = (...args: T) => void

/**
 * Minimal, allocation-friendly listener set. Listeners added while emitting
 * are not called for the current emission; removed ones are skipped.
 */
export class Emitter<T extends unknown[]> {
  private listeners: Listener<T>[] = []

  get size(): number {
    return this.listeners.length
  }

  on(listener: Listener<T>): () => void {
    this.listeners = [...this.listeners, listener]
    let active = true
    return () => {
      if (!active) return
      active = false
      this.listeners = this.listeners.filter((l) => l !== listener)
    }
  }

  emit(...args: T): void {
    const current = this.listeners
    for (let i = 0; i < current.length; i++) {
      const l = current[i]!
      if (this.listeners.includes(l)) l(...args)
    }
  }

  clear(): void {
    this.listeners = []
  }
}
