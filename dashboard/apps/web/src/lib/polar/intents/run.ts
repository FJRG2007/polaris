/**
 * Answers a question `detect.ts` read, with the data sources Polaris already
 * has and no chat model:
 *
 * - a translation goes to DeepL or Google Cloud Translation when the
 *   administrator stored a key for one (no model at all), else to the quick
 *   model the Translate app uses (`serverTranslate`), which records its own
 *   usage;
 * - the weather is Open-Meteo's, through `fetchWeather`, under the same web
 *   switch as Polar's weather tool;
 * - a calculation is `@polaris/core`'s calculator, with the exchange rates the
 *   search calculator shares (`currencyRates`).
 *
 * Each answer is a view Polar already draws (`visuals.ts`), or null when the
 * source could not answer - the question then goes to the model as usual.
 *
 * Server-only.
 */

import { fetchWeather } from "@/lib/polar/weather";
import { calcVisual } from "@/lib/polar/intents/views";
import { currencyRates } from "@/lib/search/currency-rates";
import { polarVisualSchema, type PolarVisual } from "@/lib/polar/visuals";
import { serverEngineStatus, serverTranslate, type ServerEngine } from "@/lib/translate/server-engines";
import { detectIntent, type DetectContext, type DetectedIntent, type Detection } from "@/lib/polar/intents/detect";

export interface IntentContext extends DetectContext {
    readonly userId: string;
    /** Whether this turn may reach outside the instance (the web switch). */
    readonly web: boolean;
    /** Whether the weather tool is on for this turn. */
    readonly weather: boolean;
    /** Whether the person may use the Translate app (`translate.use`), whose
     *  DeepL and Google keys are the administrator's. */
    readonly translateEngines: boolean;
    readonly units: "metric" | "imperial";
}

/** What was answered: the view, and which intent and engine answered it. */
export interface IntentAnswer {
    readonly visual: PolarVisual;
    /** `translate`, `weather`, or the calculation's shape. */
    readonly intent: string;
    /** For a translation, the engine that did it. */
    readonly engine?: ServerEngine;
}

/** Detects with exchange rates read only when the question needs them. */
export async function detectWithRates(question: string, context: DetectContext): Promise<Detection> {
    const first = detectIntent(question, context);
    if (!first || !("needsRates" in first)) return first;
    const rates = await currencyRates().catch(() => null);
    return detectIntent(question, { ...context, rates });
}

/** The engines to translate with, the ones that need no model first. */
async function translationEngines(userId: string, keyed: boolean): Promise<ServerEngine[]> {
    const status = await serverEngineStatus(userId).catch(() => null);
    if (!status) return [];
    return (["deepl", "google", "polar"] as const).filter(
        (engine) => status[engine] && (keyed || engine === "polar")
    );
}

/** The primary subtag, lower case: `es-ES` is `es`. */
function primary(tag: string | null | undefined): string | null {
    const code = tag?.split(/[-_]/)[0]?.toLowerCase();
    return code && /^[a-z]{2,3}$/.test(code) ? code : null;
}

export async function translateText(
    userId: string,
    text: string,
    from: string | null,
    to: string | null,
    locale: string,
    keyed: boolean
): Promise<IntentAnswer | null> {
    const own = primary(locale) ?? "en";
    let target = to ?? own;
    for (const engine of await translationEngines(userId, keyed)) {
        try {
            let answer = await serverTranslate(engine, userId, [text], from, target);
            let detected = primary(answer.detected) ?? from;
            // Asked into the reader's own language a text already in it: into English.
            if (!to && detected === target) {
                if (target === "en") return null;
                target = "en";
                answer = await serverTranslate(engine, userId, [text], detected, target);
                detected = primary(answer.detected) ?? detected;
            }
            const translated = answer.texts[0]?.trim();
            if (!translated) continue;
            const visual = polarVisualSchema.safeParse({
                view: {
                    kind: "translation",
                    ...(detected ? { from: detected } : {}),
                    to: target,
                    source: text.slice(0, 2_000),
                    translation: translated.slice(0, 2_000)
                }
            });
            if (visual.success) return { visual: visual.data, intent: "translate", engine };
        } catch {
            // The next engine answers; with none left the model does.
        }
    }
    return null;
}

async function weather(place: string, context: IntentContext): Promise<IntentAnswer | null> {
    if (!context.web || !context.weather) return null;
    const report = await fetchWeather({
        place,
        language: primary(context.locale) === "es" ? "es" : "en",
        units: context.units,
        days: 7
    }).catch(() => null);
    if (!report?.ok) return null;
    const visual = polarVisualSchema.safeParse({
        view: {
            kind: "weather",
            place: report.place,
            units: report.units,
            ...(report.asOf ? { asOf: report.asOf } : {}),
            ...(report.current ? { current: report.current } : {}),
            ...(report.days.length > 0 ? { days: report.days } : {})
        }
    });
    return visual.success ? { visual: visual.data, intent: "weather" } : null;
}

/** The answer to a detected question, or null to leave it to the model. */
export async function answerIntent(intent: DetectedIntent, context: IntentContext): Promise<IntentAnswer | null> {
    switch (intent.kind) {
        case "translate":
            return translateText(context.userId, intent.text, null, intent.to, context.locale, context.translateEngines);
        case "weather":
            return weather(intent.place, context);
        case "calc":
            return { visual: calcVisual(intent, context), intent: intent.shape };
    }
}
