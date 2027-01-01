export const size = n => n < 1024 ? n + " B" : (n / 1024).toFixed(1) + " KiB"
