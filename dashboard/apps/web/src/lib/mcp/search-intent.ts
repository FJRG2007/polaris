/**
 * What a `polaris_search` query is about, read from its words, so the answer
 * can lead with the app that holds the thing instead of the app whose text
 * merely mentions a word of it.
 *
 * "my IKEA lights" names a brand, which a mailbox is full of, and a kind of
 * device, which only Places holds. The word that decides is the kind: a query
 * that names a device kind, a room, a group or says "devices" or "home" is
 * about the house, and Places' devices, rooms and groups go first. The same
 * words with a mail word in them ("the IKEA email about my lights") are not.
 */

import * as core from "@polaris/core";

/** Words that say the question is about the house, beyond a device kind's own names. */
const HOME_WORDS = new Set([
    "device",
    "devices",
    "dispositivo",
    "dispositivos",
    "appareil",
    "appareils",
    "gerat",
    "gerate",
    "home",
    "house",
    "casa",
    "hogar",
    "maison",
    "haus",
    "smarthome",
    "domotica",
    "room",
    "rooms",
    "habitacion",
    "habitaciones",
    "cuarto",
    "salon",
    "estancia",
    "zone",
    "zona",
    "group",
    "groups",
    "grupo",
    "grupos",
    "scene",
    "escena",
    "iot",
    "smart",
    "bridge",
    "hub",
    "matter",
    "zigbee",
    "zwave"
]);

/** Words that say the person is looking for a message, whatever else they name. */
const MAIL_WORDS = new Set([
    "mail",
    "email",
    "emails",
    "correo",
    "correos",
    "inbox",
    "bandeja",
    "message",
    "messages",
    "mensaje",
    "mensajes",
    "order",
    "pedido",
    "invoice",
    "factura",
    "receipt",
    "recibo",
    "sent",
    "enviado",
    "newsletter",
    "thread",
    "hilo"
]);

/** The device kinds Places holds, as the concepts of `ENTITY_SYNONYMS`. */
const DEVICE_CONCEPTS = [
    "lock",
    "opener",
    "climate",
    "air",
    "switch",
    "outlet",
    "light",
    "sensor",
    "appliance",
    "camera"
] as const;

/** Names of a device kind that are as much everyday words, which do not make a query about the house. */
const EVERYDAY = new Set([
    "contact",
    "contacto",
    "power",
    "split",
    "portal",
    "toma",
    "termo",
    "air",
    "aire",
    "temperature",
    "temperatura",
    "porte",
    "tur",
    "led"
]);

const DEVICE_WORDS = new Set<string>(
    DEVICE_CONCEPTS.flatMap((concept) => [
        concept,
        ...(core.ENTITY_SYNONYMS[concept] ?? [])
    ]).filter((word) => !EVERYDAY.has(word))
);

/** What a hit's kind says it is, for the hits that belong to the house. */
const HOME_KINDS = new Set(["device", "camera", "room", "place", "group", "routine", "scene"]);

export interface SearchIntent {
    /** Apps whose hits lead the answer. */
    readonly apps: ReadonlySet<string>;
    /** Of those apps, the kinds that lead; any when empty. */
    readonly kinds: ReadonlySet<string>;
}

/** No leaning: every app is ranked on its words alone. */
export const NO_INTENT: SearchIntent = { apps: new Set(), kinds: new Set() };

const forms = (word: string): string[] =>
    word.length > 3 && word.endsWith("s") ? [word, word.slice(0, -1)] : [word];

/** The intent of a query. Pure. */
export function searchIntent(query: string): SearchIntent {
    const words = core
        .normalizeSearchText(query)
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
    const has = (set: ReadonlySet<string>) =>
        words.some((word) => forms(word).some((f) => set.has(f)));
    if (has(MAIL_WORDS)) return NO_INTENT;
    if (has(HOME_WORDS) || has(DEVICE_WORDS))
        return { apps: new Set(["places"]), kinds: HOME_KINDS };
    return NO_INTENT;
}

/** Whether a hit is what the intent leans toward. */
export function leansTo(intent: SearchIntent, hit: { app: string; kind: string }): boolean {
    if (!intent.apps.has(hit.app)) return false;
    return intent.kinds.size === 0 || intent.kinds.has(hit.kind);
}
