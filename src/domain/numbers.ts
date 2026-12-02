export const normalizeNumericText = (text: string) => text.trim().replace(/^0+(?=\d)/, '').replace(/^[,.](?=\d)/, '0$&')

export function parseNumericText(text: string, min: number, max: number, step: number): number | undefined {
  const normalized = text.replace(',', '.')
  const decimals = String(step).split('.')[1]?.length ?? 0
  if (!/^\d+(?:\.\d+)?$/.test(normalized) || (normalized.split('.')[1]?.length ?? 0) > decimals) return undefined
  const value = Number(normalized)
  return value >= min && value <= max ? value : undefined
}
