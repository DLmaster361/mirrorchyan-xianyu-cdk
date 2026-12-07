import { describe, expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import { downloadChunkBytes } from '../src/edge/chunks'

describe('EO 下载数据块兼容', () => {
  it('将 ArrayBuffer 作为原始字节读取', () => {
    const buffer = new Uint8Array([0x50, 0x4b, 0, 255]).buffer
    expect(Array.from(downloadChunkBytes(buffer))).toEqual([0x50, 0x4b, 0, 255])
  })
  it('DataView 和带偏移的 TypedArray 不引入缓冲区外的数据', () => {
    const buffer = new Uint8Array([99, 0x50, 0x4b, 0, 255, 88]).buffer
    expect(Array.from(downloadChunkBytes(new DataView(buffer, 1, 4)))).toEqual([0x50, 0x4b, 0, 255])
    expect(Array.from(downloadChunkBytes(new Uint8Array(buffer, 1, 4)))).toEqual([0x50, 0x4b, 0, 255])
  })
  it('多字节 TypedArray 保留每个原始字节，不按元素截断', () => {
    const words = new Uint16Array([0x504b, 0x1234])
    expect(downloadChunkBytes(words)).toEqual(new Uint8Array(words.buffer))
  })
  it('兼容不同运行上下文的 ArrayBuffer', () => {
    const buffer = runInNewContext('new Uint8Array([80,75,0,255]).buffer')
    expect(buffer instanceof ArrayBuffer).toBe(false)
    expect(Array.from(downloadChunkBytes(buffer))).toEqual([80, 75, 0, 255])
  })
  it('文本块按 UTF-8 转换，不把无效数据静默视作空块', () => {
    expect(downloadChunkBytes('test')).toEqual(new TextEncoder().encode('test'))
    for (const value of [null, undefined, 123, {}]) expect(() => downloadChunkBytes(value)).toThrow('数据块类型')
  })
})
