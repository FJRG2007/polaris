/**
 * One audit entry as a sentence a person reads - "Signed in with a passkey",
 * "Bound to the browser's key (DBSC, ES256)" - in the reader's language.
 *
 * Every screen that shows the trail asks this one formatter, keyed by the
 * action, so the account's own log, an organization's and the administrator's
 * never word the same event two ways. The sentences live in the `auditActions`
 * catalog: one key per action the source writes, and a `*` key for an action
 * built at runtime (`docker.container.*`), whose matched part is offered to the
 * sentence as `{what}`. An action nothing matches still reads as a sentence - the
 * area it happened in - never as the raw document behind it.
 *
 * Server-side: the sentence is written into the entry before it is sent, so the
 * metadata it is drawn from does not have to travel with it.
 */

import * as core from "@polaris/core";
import { redactAuditObject } from "@/lib/audit-redact";
import enUS from "../../messages/en-US/auditActions.json";
import esES from "../../messages/es-ES/auditActions.json";

type Sentences = Readonly<Record<string, string>>;

/** The catalogs by locale. A locale without one reads the source's. */
const CATALOGS: Partial<Record<core.Locale, Sentences>> = { "en-US": enUS, "es-ES": esES };

/** The sentence for an action nothing in the catalog names. */
const UNKNOWN: Readonly<Record<string, string>> = {
    "en-US": "Activity in {area}",
    "es-ES": "Actividad en {area}"
};

/** Parameter values longer than this are cut: a sentence is one line. */
const PARAM_MAX = 80;

/** Values that are acronyms where they appear in a sentence. */
const ACRONYM_PARAMS = new Set(["via", "alg"]);

interface Pattern {
    readonly key: string;
    readonly match: RegExp;
}

/** The `*` keys as patterns, most specific first: fewer wildcards, then longer. */
const PATTERNS: readonly Pattern[] = Object.keys(enUS)
    .filter((key) => key.includes("*"))
    .sort((a, b) => a.split("*").length - b.split("*").length || b.length - a.length)
    .map((key) => ({
        key,
        // A `*` stands for one segment or several: `${scope.audit}` may be
        // `account` or `admin.instance`.
        match: new RegExp(
            `^${key
                .split("*")
                .map((part) => part.replace(/[.+?^${}()|[\]\\-]/g, "\\$&"))
                .join("(.+?)")}$`
        )
    }));

/** "lan-sign-in" reads as "lan sign in". */
function words(code: string): string {
    return code
        .replace(/[._-]+/g, " ")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .trim()
        .toLowerCase();
}

/** The catalog key for an action and what its wildcards matched, or null. */
export function auditSentenceKey(action: string): { key: string; captured: string[] } | null {
    if (Object.hasOwn(enUS, action)) return { key: action, captured: [] };
    for (const pattern of PATTERNS) {
        const found = pattern.match.exec(action);
        if (found) return { key: pattern.key, captured: found.slice(1) };
    }
    return null;
}

/** Every key the catalog holds, for the test that pins one per written action. */
export function auditSentenceKeys(): string[] {
    return Object.keys(enUS);
}

function params(metadata: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return out;
    const safe = redactAuditObject(metadata) as Record<string, unknown>;
    for (const [name, value] of Object.entries(safe)) {
        if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")
            continue;
        let text = String(value).slice(0, PARAM_MAX);
        if (ACRONYM_PARAMS.has(name)) text = text.toUpperCase();
        out[name] = text;
    }
    return out;
}

/**
 * The parameters a sentence names that this entry does not carry are dropped
 * with the parenthesis around them, so an older entry written before a field
 * existed reads "Bound to the browser's key" rather than showing a brace.
 */
function fit(message: string, values: Record<string, string>): string {
    return message
        .replace(/\s*\(([^()]*)\)/g, (group, inner: string) => {
            const names = [...inner.matchAll(/\{(\w+)\}/g)].map((found) => found[1]!);
            return names.every((name) => Object.hasOwn(values, name)) ? group : "";
        })
        .replace(/\{(\w+)\}/g, (hole, name: string) => (Object.hasOwn(values, name) ? hole : ""));
}

/**
 * The sentence for one entry in one locale.
 *
 * `metadata` is the stored document, or "" for none; it is parsed here, only its
 * flat values are offered to the sentence, and they pass the same redaction an
 * export does first.
 */
export function describeAudit(locale: core.Locale, action: string, metadata: string): string {
    let parsed: unknown = null;
    if (metadata) {
        try {
            parsed = JSON.parse(metadata);
        } catch {
            // A document that does not parse offers nothing to the sentence.
        }
    }
    const values = params(parsed);
    const found = auditSentenceKey(action);
    if (!found) {
        const message = UNKNOWN[locale] ?? UNKNOWN[core.SOURCE_LOCALE]!;
        return core.formatMessage(locale, message, {
            area: words(core.auditArea(action)) || words(action)
        });
    }
    if (found.captured.length > 0) values.what = found.captured.map(words).join(", ");
    const message = CATALOGS[locale]?.[found.key] ?? (enUS as Sentences)[found.key]!;
    return core.formatMessage(locale, fit(message, values), values);
}
