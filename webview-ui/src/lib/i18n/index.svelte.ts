import { en } from './en';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
}

/** UI strings, English only: `en.ts` holds every key. */
class I18n {
  /** The UI language, for Intl formatting that should match the UI text. */
  readonly locale = 'en';

  t(key: string, params?: Record<string, string | number>): string {
    let str = en[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        const replacement = escapeHtml(String(v));
        // Use a function replacer so `$&`, `$1`, etc. in replacement are not
        // interpreted as special replacement patterns by replaceAll.
        str = str.replaceAll(`{${k}}`, () => replacement);
      }
    }
    return str;
  }
}

export const i18n = new I18n();

export function t(key: string, params?: Record<string, string | number>): string {
  return i18n.t(key, params);
}
