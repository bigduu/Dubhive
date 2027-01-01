export const size = n => {
  if (n < 1024) return n + " B"

  const roundedKiB = (n / 1024).toFixed(1)
  if (Number(roundedKiB) < 1024) return roundedKiB + " KiB"
  return (n / (1024 * 1024)).toFixed(1) + " MiB"
}
