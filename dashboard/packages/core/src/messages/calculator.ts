/**
 * The calculator's words, one file per locale (see `calculator-words.ts`). A
 * new locale is its `calculator.json` plus one line below. A partial locale may
 * have none yet, and its readers type English, which every locale reads; a
 * complete one must (`test/calculator-words.test.ts`).
 */

import enUS from "./en-US/calculator.json" with { type: "json" };
import esES from "./es-ES/calculator.json" with { type: "json" };
import type { Locale } from "../i18n/locales.js";

export const CALCULATOR_PACKS: Readonly<Partial<Record<Locale, unknown>>> = { "en-US": enUS, "es-ES": esES };
