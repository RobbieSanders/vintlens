/** Async mutual exclusion, standing in for Java `synchronized` blocks across awaits. */
export class Mutex {
  private tail: Promise<void> = Promise.resolve()

  async run<T>(operation: () => Promise<T> | T): Promise<T> {
    let release!: () => void
    const next = new Promise<void>(resolve => { release = resolve })
    const previous = this.tail
    this.tail = previous.then(() => next)
    await previous
    try {
      return await operation()
    } finally {
      release()
    }
  }
}
