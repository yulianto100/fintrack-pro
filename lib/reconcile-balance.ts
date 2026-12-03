export function reconcileBalance(actual: string, recorded: number): number | null {
  if (!/^-?\d+(\.\d{1,2})?$/.test(actual.trim()) || !Number.isFinite(recorded)) return null
  const value = Number(actual)
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER / 100 || Math.abs(recorded) > Number.MAX_SAFE_INTEGER / 100) return null
  return (Math.round(value * 100) - Math.round(recorded * 100)) / 100
}
