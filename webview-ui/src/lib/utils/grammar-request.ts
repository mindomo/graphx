import type { LanguageRegistration } from 'shiki';
import { request } from '../host';

// Ask the extension for the TextMate grammar an installed extension contributes
// for a VS Code language id (issue #60). Resolves null when there is none or
// the extension doesn't answer, so the caller can fall back to bundled Shiki
// grammars.

const REQUEST_TIMEOUT_MS = 10_000;

export function requestGrammar(languageId: string): Promise<LanguageRegistration[] | null> {
  return request('getGrammar', { languageId }, { timeoutMs: REQUEST_TIMEOUT_MS }).then(
    regs => (Array.isArray(regs) && regs.length > 0 ? regs as unknown as LanguageRegistration[] : null),
    () => null,
  );
}
