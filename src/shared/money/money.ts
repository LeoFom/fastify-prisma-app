export const MAX_ORDER_MINOR = 9_999_999_999n // Order Decimal(10,2).

type DecimalValue = { toString(): string }

export function decimalToMinor(value: DecimalValue): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.toString())
  if (!match) throw new RangeError('Invalid persisted money value')
  const result = BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'))
  if (result > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError('Money exceeds safe integer range')
  return Number(result)
}

export function lineTotalMinor(unitPriceMinor: number, quantity: number): number {
  if (!Number.isSafeInteger(unitPriceMinor) || unitPriceMinor < 0)
    throw new RangeError('Invalid unit price')
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99)
    throw new RangeError('Invalid quantity')
  const total = BigInt(unitPriceMinor) * BigInt(quantity)
  if (total > MAX_ORDER_MINOR) throw new RangeError('Amount exceeds order limit')
  return Number(total)
}

export function sumMinor(values: number[]): number {
  const total = values.reduce((sum, value) => {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Invalid minor amount')
    return sum + BigInt(value)
  }, 0n)
  if (total > MAX_ORDER_MINOR) throw new RangeError('Amount exceeds order limit')
  return Number(total)
}
