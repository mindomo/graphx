import { describe, it, expect } from 'vitest';
import { i18n, t } from '../index.svelte';
import { en } from '../en';

describe('I18n', () => {
  it('returns the key itself when not found', () => {
    expect(t('does.not.exist.anywhere')).toBe('does.not.exist.anywhere');
  });

  it('serves the English strings', () => {
    expect(t('toolbar.history')).toBe('Graph');
    expect(i18n.locale).toBe('en');
  });

  it('every string is non-empty', () => {
    for (const [key, value] of Object.entries(en)) {
      expect(typeof value, `${key} should be a string`).toBe('string');
      expect(value.trim().length, `${key} should not be blank`).toBeGreaterThan(0);
    }
  });

  it('substitutes named placeholders', () => {
    // Use a parameter the message bus i18n keys actually accept.
    // 'createBranch.branchExists' takes {name}.
    expect(t('createBranch.branchExists', { name: 'main' })).toContain('main');
  });

  it('HTML-escapes interpolated values to prevent injection', () => {
    const result = t('createBranch.branchExists', { name: '<script>alert(1)</script>' });
    expect(result).not.toContain('<script>');
    expect(result).toContain('&lt;script&gt;');
  });

  it('does not interpret $& / $1 as regex back-references in replacement', () => {
    // replaceAll(pattern, fn) avoids this trap. Verify with a value that
    // would otherwise be substituted by the regex replacer.
    const result = t('createBranch.branchExists', { name: '$&-test' });
    expect(result).toContain('$&amp;-test');
  });
});
