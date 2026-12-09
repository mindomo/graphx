// Initials for people without an avatar picture: drawn on a disc in the graph
// node and wherever else an avatar would be.

/**
 * Two letters for a person: the first letters of the first and last word of
 * their name ("Ada King Lovelace" → "AL"), or the first two letters of a
 * one-word name ("ada" → "AD"). Without a name, the email's user part is used,
 * split the same way ("ada.lovelace@x.org" → "AL"). Words are split at
 * anything that isn't a letter or digit (spaces, `.`, `_`, `-`, `+`,
 * brackets...). "?" when there is nothing to take letters from.
 */
export function initials(name: string, email = ''): string {
  const source = words(name).length > 0 ? name : email.split('@')[0];
  const parts = words(source);
  if (parts.length === 0) return '?';
  const first = Array.from(parts[0]);
  const letters = parts.length > 1 ? first[0] + Array.from(parts[parts.length - 1])[0] : first.slice(0, 2).join('');
  return letters.toLocaleUpperCase();
}

/**
 * `fontSize`, made smaller when `text` would be wider than `maxWidth` at it:
 * wide letters ("MW") and CJK pairs need it, most pairs fit as they are.
 * Widths are estimated per character, as fractions of the font size.
 */
export function fitInitials(text: string, fontSize: number, maxWidth: number): number {
  let em = 0;
  for (const ch of text) em += /[MWmwŒÆƜШЩЖЮФ]/u.test(ch) ? 0.92 : /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch) ? 1 : 0.66;
  return em * fontSize > maxWidth ? maxWidth / em : fontSize;
}

function words(text: string): string[] {
  return text.split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
}

/** Background colours for an initials disc; each person keeps one (by email). */
const DISC_COLORS = ['#5b8def', '#9b72cf', '#45a675', '#d17b49', '#d05f7a', '#4f9da6', '#8a8f3c', '#b0646e'];

/** The disc colour for a person (stable: a hash of the lower-cased email, else the name). */
export function initialsColor(email: string, name = ''): string {
  const key = (email.trim() || name.trim()).toLowerCase();
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return DISC_COLORS[(h >>> 0) % DISC_COLORS.length];
}
