export function searchExcerpt(text, term) {
  const i = text.toLowerCase().indexOf(term)
  return Array.from(text.slice(Math.max(0,i-30))).slice(0,90).join("")
}
