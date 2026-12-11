import { describe, expect, it } from "vitest";
import { detectIntent, fold, languageCode, type DetectContext } from "@/lib/polar/intents/detect";

const NOW = Date.UTC(2026, 11, 11, 10, 0);
const rates = { base: "EUR", date: "2026-12-10", rates: { EUR: 1, USD: 1.08, GBP: 0.85, JPY: 160 } };
const en: DetectContext = { locale: "en-US", timeZone: "Europe/Madrid", now: NOW, rates };
const es: DetectContext = { locale: "es-ES", timeZone: "Europe/Madrid", now: NOW, rates };

function intentOf(question: string, context: DetectContext = en) {
    const found = detectIntent(question, context);
    return found && "intent" in found ? found.intent : null;
}

describe("detectIntent: translation", () => {
    it("reads translate X to Y in English and Spanish, keeping the person's spelling", () => {
        expect(intentOf("Translate good morning to Spanish")).toEqual({ kind: "translate", text: "good morning", to: "es" });
        expect(intentOf("¿Cómo se dice 'buenos días' en inglés?", es)).toEqual({ kind: "translate", text: "buenos días", to: "en" });
        expect(intentOf("traduce Mañana será otro día al francés", es)).toEqual({ kind: "translate", text: "Mañana será otro día", to: "fr" });
        expect(intentOf("how do you say thank you in japanese")).toEqual({ kind: "translate", text: "thank you", to: "ja" });
    });

    it("reads translate X with no language as the reader's", () => {
        expect(intentOf("translate guten Tag")).toEqual({ kind: "translate", text: "guten Tag", to: null });
    });

    it("never takes code or a reference to the conversation for a translation", () => {
        expect(detectIntent("translate this function to Python", en)).toBeNull();
        expect(detectIntent("Translate this function to Python", es)).toBeNull();
        expect(detectIntent("translate that to French", en)).toBeNull();
        expect(detectIntent("traduce esto al inglés", es)).toBeNull();
        expect(detectIntent("translate the code into rust", en)).toBeNull();
        expect(detectIntent("translate my notes to markdown", en)).toBeNull();
    });

    it("knows language names in several languages", () => {
        expect(languageCode("Inglés")).toBe("en");
        expect(languageCode("english")).toBe("en");
        expect(languageCode("allemand")).toBe("de");
        expect(languageCode("python")).toBeNull();
    });
});

describe("detectIntent: weather", () => {
    it("reads a place in English and Spanish", () => {
        expect(intentOf("What's the weather in Madrid?")).toEqual({ kind: "weather", place: "Madrid" });
        expect(intentOf("¿Qué tiempo hace en Ciudad de México?", es)).toEqual({ kind: "weather", place: "Ciudad de México" });
        expect(intentOf("weather in New York today")).toEqual({ kind: "weather", place: "New York" });
    });

    it("leaves a question about weather in code or the conversation alone", () => {
        expect(intentOf("what's the weather in it")).toBeNull();
    });

    it("reads a place before the word weather, never small talk about it", () => {
        expect(intentOf("Lisbon weather")).toEqual({ kind: "weather", place: "Lisbon" });
        expect(intentOf("nice weather")).toBeNull();
        expect(intentOf("good weather")).toBeNull();
        expect(intentOf("how's the weather")).toBeNull();
        expect(intentOf("what weather")).toBeNull();
    });
});

describe("detectIntent: calculations", () => {
    it("reads arithmetic and percentages", () => {
        expect(intentOf("2+2")).toMatchObject({ kind: "calc", shape: "calculator", result: { value: 4 } });
        expect(intentOf("what is 15% of 200?")).toMatchObject({ kind: "calc", shape: "calculator", result: { value: 30 } });
        expect(intentOf("cuánto es 15% de 200", es)).toMatchObject({ kind: "calc", shape: "calculator", result: { value: 30 } });
    });

    it("reads unit and currency conversions", () => {
        expect(intentOf("convert 5 km to miles")).toMatchObject({ kind: "calc", shape: "conversion", result: { unit: "mi" } });
        expect(intentOf("100 usd in eur")).toMatchObject({ kind: "calc", shape: "conversion", result: { currency: "EUR" } });
        expect(intentOf("100 dólares en euros", es)).toMatchObject({ kind: "calc", shape: "conversion" });
    });

    it("asks for exchange rates only when a question needs them", () => {
        expect(detectIntent("100 usd in eur", { ...en, rates: undefined })).toEqual({ tier: 1, needsRates: true });
        expect(detectIntent("2+2", { ...en, rates: undefined })).toMatchObject({ tier: 1 });
    });

    it("reads the time somewhere and spans of days", () => {
        expect(intentOf("what time is it in Tokyo?")).toMatchObject({ kind: "calc", shape: "time", result: { time: { timeZone: "Asia/Tokyo" } } });
        expect(intentOf("¿qué hora es en Tokio?", es)).toMatchObject({ kind: "calc", shape: "time" });
        expect(intentOf("days until 25 dec")).toMatchObject({ kind: "calc", shape: "date", result: { value: 14, unit: "d" } });
    });

    it("does not answer a bare number or word as a calculation", () => {
        expect(detectIntent("2024", en)).toBeNull();
        expect(detectIntent("tomorrow", en)).toBeNull();
        expect(detectIntent("hello", en)).toBeNull();
    });
});

describe("detectIntent: tiers", () => {
    it("sends a short widget-like question it cannot read to the light tier", () => {
        expect(detectIntent("is it going to be windy in Lisbon on Sunday?", en)).toEqual({ tier: 2 });
        expect(detectIntent("how many ounces in a pound and a half", en)).toEqual({ tier: 2 });
    });

    it("leaves everything else to the full turn", () => {
        expect(detectIntent("Write me a poem about the sea", en)).toBeNull();
        expect(detectIntent("what time is the meeting with the design team about the new release on friday afternoon next week", en)).toBeNull();
        expect(detectIntent("line one\ntranslate hola to english", en)).toBeNull();
    });

    it("folds case, accents and punctuation", () => {
        expect(fold("  ¿Qué  TIEMPO hace? ")).toBe("que tiempo hace");
    });
});
