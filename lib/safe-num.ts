/** Coerce a STORED numeric field to a finite number; corrupt values (NaN,
 *  Infinity, non-numeric strings) become 0.
 *
 *  `Number(x || 0)` does NOT guard: `Number('abc' || 0)` is NaN, and every
 *  `NaN < x` / `NaN <= 0` comparison is false — so one corrupt row silently
 *  disables balance/limit guards and then writes NaN back into the record.
 *  Always read stored numbers through this helper.
 *
 *  Kept in its own import-free module so standalone tsc compiles
 *  (scripts/regression-contract.test.mjs) can resolve it.
 */
export function safeNum(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}
