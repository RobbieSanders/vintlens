/** An error whose message is intended for display (Java code threw plain `Exception`). */
export class SafeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SafeError'
  }
}

export function safe(error: unknown): string {
  if (error instanceof SafeError) return error.message
  const name = error instanceof Error ? (error.name === 'Error' ? 'IOException' : error.name) : 'Error'
  return `Network or device error (${name}).`
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
