import { describe, expect, it } from 'vitest';
import {
  joinAlternateNames,
  MAX_ALTERNATE_NAMES,
  splitAlternateNames,
} from './alternate-names';

/** Constructed, never typed — the repo's control-character rule. */
const ZWNJ = String.fromCharCode(0x200c);
const NBSP = String.fromCharCode(0xa0);

describe('splitAlternateNames', () => {
  it('reads nothing as no names', () => {
    expect(splitAlternateNames(null)).toEqual([]);
    expect(splitAlternateNames(undefined)).toEqual([]);
    expect(splitAlternateNames('')).toEqual([]);
  });

  it('splits on the comma and the Persian comma', () => {
    expect(splitAlternateNames('بیوفلین,BioFeline، بایو فلاین')).toEqual([
      'بیوفلین',
      'BioFeline',
      'بایو فلاین',
    ]);
  });

  it('reads the same name typed with Arabic ي or ك as a repeat', () => {
    expect(splitAlternateNames('بیوفلین، بيوفلين، کت، كت')).toEqual([
      'بیوفلین',
      'کت',
    ]);
  });

  it('trims each name and collapses the spaces inside it', () => {
    expect(
      splitAlternateNames(`  BioFeline${NBSP}  Relax  ،  بیوفلین `),
    ).toEqual(['BioFeline Relax', 'بیوفلین']);
  });

  it('keeps the ZWNJ inside a Persian name', () => {
    expect(splitAlternateNames(`خمیر آرام${ZWNJ}بخش`)).toEqual([
      `خمیر آرام${ZWNJ}بخش`,
    ]);
  });

  it('drops empty names and names of nothing but ZWNJ or spaces', () => {
    expect(splitAlternateNames(`,، ,${ZWNJ}, ${ZWNJ} ,بیوفلین,`)).toEqual([
      'بیوفلین',
    ]);
  });

  it('strips a ZWNJ at either end, so a stray one cannot hide a repeat', () => {
    expect(
      splitAlternateNames(`${ZWNJ}BioFeline${ZWNJ}، BioFeline، ${ZWNJ}بیوفلین`),
    ).toEqual(['BioFeline', 'بیوفلین']);
  });

  it('drops a name with no letter or digit in it', () => {
    expect(splitAlternateNames('-، .، ؟، BioFeline، ۱۰')).toEqual([
      'BioFeline',
      '۱۰',
    ]);
  });

  it('keeps a repeat only the first time, ignoring Latin case', () => {
    expect(
      splitAlternateNames('BioFeline، biofeline، بیوفلین، BIOFELINE، بیوفلین'),
    ).toEqual(['BioFeline', 'بیوفلین']);
  });

  it('keeps the order the names were typed in', () => {
    expect(splitAlternateNames('ج، ب، الف')).toEqual(['ج', 'ب', 'الف']);
  });

  it('caps nothing itself: the input schema refuses past the limit', () => {
    const many = Array.from(
      { length: MAX_ALTERNATE_NAMES + 2 },
      (_, i) => `name${i}`,
    );
    expect(splitAlternateNames(many.join(','))).toHaveLength(many.length);
  });
});

describe('joinAlternateNames', () => {
  it('joins the names with the Persian comma', () => {
    expect(joinAlternateNames(['بیوفلین', 'BioFeline'])).toBe(
      'بیوفلین، BioFeline',
    );
  });

  it('stores no names as null, not an empty string', () => {
    expect(joinAlternateNames([])).toBeNull();
  });

  it('round-trips through split', () => {
    const line = joinAlternateNames(['بیوفلین', 'BioFeline Relax']);
    expect(joinAlternateNames(splitAlternateNames(line))).toBe(line);
  });
});
