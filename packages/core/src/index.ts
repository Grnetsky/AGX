/**
 * @agx-js/core — framework independent Agent Experience core.
 */
export * from './state'
export * from './errors'
export * from './events'
export * from './commands'
export * from './adapter'
export * from './reducer'
export * from './store'
export * from './middleware'
export * from './middlewares'
export * from './tools'
export * from './agent'
export * from './selectors'
export * from './replay'
export * from './testing'
export { generateId } from './utils/id'
export { Emitter } from './utils/emitter'
export { shallowEqual, deepEqual } from './utils/equality'
export { parsePartialJson, safeJsonParse } from './utils/partial-json'
export {
  applyPatch,
  applyPatchOperation,
  createPatch,
  getByPointer,
  parsePointer,
  JsonPatchError,
  type JsonPatchOperation,
} from './utils/json-patch'
