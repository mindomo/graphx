/** A piece of text, and whether it is an occurrence of the searched words. */
export interface MarkPart {
  text: string;
  hit: boolean;
}

/**
 * Splits `text` around every occurrence of `query` (case ignored), so the
 * occurrences can be marked. An empty query, or none found: the text whole.
 */
export function markParts(text: string, query: string): MarkPart[] {
  const q = query.toLowerCase();
  if (!q || !text) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  // Lowercasing can change a string's length (e.g. 'İ'): then match nothing rather than mark the wrong letters.
  if (lower.length !== text.length) return [{ text, hit: false }];
  const parts: MarkPart[] = [];
  let at = 0;
  for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, i + q.length)) {
    if (i > at) parts.push({ text: text.slice(at, i), hit: false });
    parts.push({ text: text.slice(i, i + q.length), hit: true });
    at = i + q.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts.length > 0 ? parts : [{ text, hit: false }];
}
