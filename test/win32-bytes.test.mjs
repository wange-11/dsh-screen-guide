import test from 'node:test'
import assert from 'node:assert/strict'

test('readBytes/writeBytes copy through native memory (no external ArrayBuffer views)', { skip: process.platform !== 'win32' }, async () => {
  const koffi = (await import('koffi')).default
  const { readBytes, writeBytes } = await import('../helper/win32.js')
  const ptr = koffi.alloc('uint8_t', 32)
  try {
    const src = Uint8Array.from([0, 1, 127, 128, 254, 255])
    writeBytes(ptr, src)
    src.fill(0)
    assert.equal(readBytes(ptr, 6).toString('hex'), '00017f80feff')

    const out = readBytes(ptr, 6)
    assert.ok(Buffer.isBuffer(out))
    out.fill(9)
    assert.equal(readBytes(ptr, 6).toString('hex'), '00017f80feff', 'readBytes returns a copy, not a live view')

    writeBytes(ptr, Buffer.from([9, 8, 7, 6, 5, 4, 3, 2]))
    assert.deepEqual([...readBytes(ptr, 8)], [9, 8, 7, 6, 5, 4, 3, 2])
  } finally {
    koffi.free(ptr)
  }
})
