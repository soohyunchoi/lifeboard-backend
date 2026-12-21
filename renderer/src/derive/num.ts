// Rounding that matches Python's round() on the exact binary value (0.225 → 0.23, 2.485 → 2.48), so derived
// numbers agree with the reference scripts. Math.round(x * 100) / 100 gets both of those wrong.

/** Round to `digits` decimals, half away from zero on the exact double value. */
export function roundTo(x: number, digits = 0): number {
  if (!Number.isFinite(x)) return x
  const r = Number(x.toFixed(digits))
  return Object.is(r, -0) ? 0 : r
}
