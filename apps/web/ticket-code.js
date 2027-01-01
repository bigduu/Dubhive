export function ticketCode(number) {
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) return ''
  return `D-${String(number).padStart(3, '0')}`
}
