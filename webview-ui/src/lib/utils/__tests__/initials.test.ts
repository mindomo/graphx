import { describe, it, expect } from 'vitest';
import { initials, initialsColor, fitInitials } from '../initials';

describe('initials', () => {
  it('takes the first letters of the first and last word of the name', () => {
    expect(initials('Ada Lovelace')).toBe('AL');
    expect(initials('Ada King Lovelace')).toBe('AL');
    expect(initials('  jean-luc   picard ')).toBe('JP');
    expect(initials('Zoltán Lőrincz')).toBe('ZL');
  });

  it('splits a user-name-like name at dots, underscores, dashes and the like', () => {
    expect(initials('ada.lovelace')).toBe('AL');
    expect(initials('ada_lovelace')).toBe('AL');
    expect(initials('ada-lovelace')).toBe('AL');
    expect(initials('dependabot[bot]')).toBe('DB');
  });

  it('takes the first two letters of a one-word name', () => {
    expect(initials('ada')).toBe('AD');
    expect(initials('A')).toBe('A');
    expect(initials('李雷')).toBe('李雷');
  });

  it('falls back to the email user part when there is no name', () => {
    expect(initials('', 'ada.lovelace@example.com')).toBe('AL');
    expect(initials('  ', 'root@example.com')).toBe('RO');
    expect(initials('...', '12345+octo-cat@users.noreply.github.com')).toBe('1C');
  });

  it('gives "?" when there is nothing to take letters from', () => {
    expect(initials('', '')).toBe('?');
    expect(initials('--', '@x.org')).toBe('?');
  });

  it('keeps a character outside the BMP whole', () => {
    expect(initials('𝒜da 𝒵oe')).toBe('𝒜𝒵');
  });
});

describe('initialsColor', () => {
  it('gives a person one colour, whatever the email case', () => {
    expect(initialsColor('Ada@Example.com')).toBe(initialsColor('ada@example.com'));
    expect(initialsColor('ada@example.com')).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('spreads people over the colours', () => {
    const colors = new Set(Array.from({ length: 40 }, (_, i) => initialsColor(`user${i}@example.com`)));
    expect(colors.size).toBeGreaterThan(4);
  });
});

describe('fitInitials', () => {
  it('keeps the font size for pairs that fit', () => {
    expect(fitInitials('AL', 10, 16)).toBe(10);
    expect(fitInitials('?', 10, 16)).toBe(10);
  });

  it('shrinks wide pairs to the width', () => {
    const size = fitInitials('MW', 10, 16);
    expect(size).toBeLessThan(10);
    expect(fitInitials('李雷', 10, 16)).toBeLessThan(size);
  });
});
