export function isDatabaseKey(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 &&
    Buffer.byteLength(value, 'utf8') <= 768 && !/[.#$\[\]/\u0000-\u001f\u007f]/.test(value)
}
