import { LOCALES, setLocale, t, useLocale, type Locale } from '../i18n'

const IconGlobe = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
    <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3Z" />
  </svg>
)

export function LanguagePicker() {
  const locale = useLocale()
  return (
    <label className="lang-picker" title={t('lang.label')}>
      <IconGlobe />
      <span className="sr-only">{t('lang.label')}</span>
      <select value={locale} onChange={(e) => setLocale(e.target.value as Locale)}>
        {LOCALES.map((l) => <option key={l.id} value={l.id}>{l.short} · {l.label}</option>)}
      </select>
      <span className="lang-short" aria-hidden>{LOCALES.find((l) => l.id === locale)!.short}</span>
    </label>
  )
}
