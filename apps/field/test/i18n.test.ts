import { describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en';
import { sw } from '../src/i18n/sw';

// Only the dictionaries are tested here. translate() also needs expo-localization.
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('translations', () => {
  it('has the same messages in English and Swahili', () => {
    expect(Object.keys(sw).sort()).toEqual(Object.keys(en).sort());
  });

  it.each(Object.keys(en) as (keyof typeof en)[])('fills in the same values in %s', (key) => {
    expect(placeholders(sw[key])).toEqual(placeholders(en[key]));
    expect(sw[key].trim()).not.toBe('');
  });
});
