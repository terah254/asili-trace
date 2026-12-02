import { getLocales } from 'expo-localization';
import { en, type MessageKey } from './en';
import { sw } from './sw';

export type Language = 'en' | 'sw';
export type { MessageKey };

const messages: Record<Language, Record<MessageKey, string>> = { en, sw };

/** Swahili if the phone is set to Swahili, otherwise English. */
export function phoneLanguage(): Language {
  return getLocales()[0]?.languageCode === 'sw' ? 'sw' : 'en';
}

/** Looks up a message and fills in values such as {count}. */
export function translate(
  language: Language,
  key: MessageKey,
  values: Record<string, string | number> = {},
): string {
  return messages[language][key].replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}
