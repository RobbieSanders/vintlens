export interface VintLensBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  send(channel: string, ...args: unknown[]): void
  on(channel: string, listener: (payload: unknown) => void): () => void
}

declare global {
  interface Window {
    vintlens: VintLensBridge
  }
}
