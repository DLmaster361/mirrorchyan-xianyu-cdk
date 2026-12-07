// EO readers document Chunk as string | ArrayBuffer | ArrayBufferView.
// Normalize the raw bytes rather than assuming Node/browser Uint8Array chunks.
export function downloadChunkBytes(value: unknown): Uint8Array {
  if (typeof value === 'string') return new TextEncoder().encode(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (value instanceof ArrayBuffer || Object.prototype.toString.call(value) === '[object ArrayBuffer]') {
    return new Uint8Array(value as ArrayBuffer)
  }
  throw new Error('下载数据块类型不受支持')
}
