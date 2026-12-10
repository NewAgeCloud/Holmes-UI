import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import frTranslations from './locales/fr.json'
import enTranslations from './locales/en.json'
import arTranslations from './locales/ar.json'

export type Language = 'fr' | 'en' | 'ar'


const translations = {
  fr: frTranslations,
  en: enTranslations,
  ar: arTranslations,
} as const

type Dictionary = typeof frTranslations
export type TranslationKey = keyof Dictionary

const I18nContext = createContext<{ language: Language; setLanguage: (language: Language) => void; t: (key: TranslationKey, params?: Record<string, string | number>) => string }>({ language: 'fr', setLanguage: () => {}, t: (key) => key })

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => {
    const saved = localStorage.getItem('language')
    return saved === 'en' || saved === 'ar' || saved === 'fr' ? saved : 'fr'
  })
  const setLanguage = (value: Language) => { setLanguageState(value); localStorage.setItem('language', value) }
  useEffect(() => { document.documentElement.lang = language; document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr' }, [language])
  const value = useMemo(() => ({
    language,
    setLanguage,
    t: (key: TranslationKey, params?: Record<string, string | number>) => {
      let text: string = (translations[language] as Record<string, string>)[key] ?? (translations.fr as Record<string, string>)[key] ?? key
      if (params) for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value))
      return text
    },
  }), [language])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useTranslation() { return useContext(I18nContext) }
