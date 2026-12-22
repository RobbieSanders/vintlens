export interface ArgusViewBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  send(channel: string, ...args: unknown[]): void
  on(channel: string, listener: (payload: unknown) => void): () => void
  getFilePath?(file: File): string
}

declare global {
  interface Window {
    argusview: ArgusViewBridge
  }
}
