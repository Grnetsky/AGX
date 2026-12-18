import { describe, expect, it } from 'vitest'
import { applyPatch, createPatch, JsonPatchError, parsePartialJson } from '@agx-js/core'

describe('parsePartialJson', () => {
  it.each([
    ['{"a": 1, "b": "hel', { a: 1, b: 'hel' }],
    ['{"a": [1, 2, {"c": tr', { a: [1, 2, {}] }],
    ['{"a": tru', {}],
    ['{"a"', {}],
    ['{"a": "x\\', { a: 'x' }],
    ['[1, 2.', [1, 2]],
    ['{"n": -', {}],
    ['"abc', 'abc'],
    ['{"a":{"b":{"c":"d"}}}', { a: { b: { c: 'd' } } }],
    ['', undefined],
  ])('%s', (input, expected) => {
    expect(parsePartialJson(input)).toEqual(expected)
  })
})

describe('json patch', () => {
  const doc = { a: { b: [1, 2] }, c: 'x' }

  it('applies operations immutably', () => {
    const out = applyPatch(doc, [
      { op: 'add', path: '/a/b/-', value: 3 },
      { op: 'replace', path: '/c', value: 'y' },
      { op: 'remove', path: '/a/b/0' },
      { op: 'copy', from: '/c', path: '/d' },
      { op: 'move', from: '/d', path: '/e' },
      { op: 'test', path: '/e', value: 'y' },
    ])
    expect(out).toEqual({ a: { b: [2, 3] }, c: 'y', e: 'y' })
    expect(doc).toEqual({ a: { b: [1, 2] }, c: 'x' })
  })

  it('throws on invalid paths', () => {
    expect(() => applyPatch(doc, [{ op: 'replace', path: '/nope', value: 1 }])).toThrow(JsonPatchError)
    expect(() => applyPatch(doc, [{ op: 'test', path: '/c', value: 'z' }])).toThrow(JsonPatchError)
  })

  it('createPatch round-trips', () => {
    const a = { x: [1, 2, 3], y: { z: 1 }, k: 'a/b' }
    const b = { x: [1, 5], y: { z: 1, w: 2 }, n: null }
    expect(applyPatch(a, createPatch(a, b))).toEqual(b)
  })
})
