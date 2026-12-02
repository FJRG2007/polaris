# BUG-0253: Amounts were written the way the interface language writes them, not the region

- Area: Display preferences
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: in Spain the € goes after the number)

## Seen

Somebody in Spain reading Polaris in English saw "€12.50" instead of
"12,50 €". Every amount and grouped number followed the interface language,
so the only way to get Spain's separators and symbol placement was to switch
the whole interface to Spanish.

## Cause

`createDisplayFormat` (`packages/core/src/schemas/display.ts`) formatted
money and numbers with `Intl.NumberFormat(localeFor(language))`, and most
screens that built their own formatter did the same with `useLocale()`, the
browser default (`undefined`), or a fixed `"en-US"`. There was no notion of a
region apart from the language.

## Changed

- `packages/core/src/i18n/region.ts`: a region kept apart from the language,
  as macOS and Windows ("Region" vs "Language") and Google Sheets (a locale
  apart from the display language) do. `auto` resolves from the browser's language list, then the
  country of its time zone (`time-zone-countries.ts`, generated from tzdata's
  `zone.tab`), then the interface language. `numberLocaleFor` turns a language
  and a region into the tag numbers are written with.
- `packages/core/src/schemas/display.ts`: an optional `region` display
  preference, `auto` by default, so every stored blob still reads;
  `DisplayFormat.numberLocale`, used by `currency()` and `number()`.
- `apps/web/src/lib/display-prefs-service.ts`: the server resolves `auto`
  while it renders, from the request's `Accept-Language` (the same list as
  `navigator.languages`) and the time zone the browser reported, so the first
  paint already has the right format and hydration has nothing to correct.
- Settings > Display: a "Number format" choice with a live sample.
- Every screen that formatted money or numbers itself now uses the region's
  number locale. Printed receipts, bills, kitchen and shift tickets, and the
  managers' shift alerts use the venue's country instead of the reader's.
