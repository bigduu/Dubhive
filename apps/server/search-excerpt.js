export function searchExcerpt(text, term) {
  if (
    typeof text !== 'string' ||
    typeof term !== 'string' ||
    text.length === 0 ||
    term.length === 0
  ) {
    return '';
  }

  const escapedTerm = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(escapedTerm, 'iu').exec(text);

  if (!match) {
    return '';
  }

  const start = match.index;
  const end = start + match[0].length;

  const beforeChars = Array.from(text.slice(0, start));
  const afterChars = Array.from(text.slice(end));

  const leftTruncated = beforeChars.length > 24;
  const rightTruncated = afterChars.length > 24;

  const before = beforeChars.slice(-24).join('');
  const after = afterChars.slice(0, 24).join('');

  return `${leftTruncated ? '…' : ''}${before}${text.slice(start, end)}${after}${rightTruncated ? '…' : ''}`;
}
