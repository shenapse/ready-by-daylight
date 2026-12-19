import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import en from './locales/en.json';
import ja from './locales/ja.json';

export interface UiLocaleMeta {
  code: string;
  nativeName: string;
  englishName: string;
  direction: 'ltr' | 'rtl';
  messages: Record<string, string>;
}

/**
 * Translator extension surface:
 * To add a new UI language, add `locales/<code>.json` and register one entry here.
 * Game catalog entities automatically support all 14 official DbD locales!
 */
export const UI_LOCALES: readonly UiLocaleMeta[] = [
  {
    code: 'en',
    nativeName: 'English',
    englishName: 'English',
    direction: 'ltr',
    messages: en,
  },
  {
    code: 'ja',
    nativeName: '日本語',
    englishName: 'Japanese',
    direction: 'ltr',
    messages: ja,
  },
] as const;

export type UiLocaleKey = keyof typeof en;

const STORAGE_KEY = 'rbd:locale';

function detectInitialLocale(): string {
  if (typeof window === 'undefined') return 'en';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && UI_LOCALES.some((l) => l.code === saved)) {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  const nav = window.navigator?.language?.toLowerCase() ?? 'en';
  if (nav.startsWith('ja')) return 'ja';
  return 'en';
}

export function formatMessage(
  locale: string,
  key: string,
  params?: Record<string, string | number>,
): string {
  const active = UI_LOCALES.find((l) => l.code === locale) ?? UI_LOCALES[0]!;
  const template = active.messages[key] ?? en[key as UiLocaleKey] ?? key;
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, token: string) => {
    const val = params[token];
    return val === undefined ? `{{${token}}}` : String(val);
  });
}

export interface I18nContextValue {
  locale: string;
  setLocale: (next: string) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  locales: readonly UiLocaleMeta[];
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [locale, setLocaleState] = useState<string>(() => detectInitialLocale());

  const setLocale = useCallback((next: string) => {
    setLocaleState(next);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
        document.documentElement.lang = next;
      } catch {
        // ignore
      }
    }
  }, []);

  const t = useCallback(
    (key: string, params?: Record<string, string | number>) => formatMessage(locale, key, params),
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, setLocale, t, locales: UI_LOCALES }),
    [locale, setLocale, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used inside <I18nProvider>');
  }
  return ctx;
}
