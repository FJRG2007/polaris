/**
 * What a `polaris_search` query is about, read from its words, so the answer
 * can lead with the app that holds the thing instead of the app whose text
 * merely mentions a word of it.
 *
 * "my IKEA lights" names a brand, which a mailbox is full of, and a kind of
 * device, which only the home app holds. The word that decides is the kind: a query
 * that names a device kind, a room, a group or says "devices" is
 * about the house, and the house's devices, rooms and groups go first. The same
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
    "cocina",
    "kitchen",
    "bedroom",
    "dormitorio",
    "bathroom",
    "bano",
    "living",
    "lounge",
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

/**
 * Words that name an app's things, to the apps whose search answers them. A
 * query naming any of these is asked of those apps and no others. Words as
 * much about money or paper ("invoice", "order") name none.
 */
const APP_WORDS: readonly (readonly [apps: readonly string[], words: ReadonlySet<string>])[] = (
    [
        [["mail"], "mail email correo inbox bandeja gmail newsletter"],
        [["mail", "chat"], "message mensaje"],
        [["chat"], "chat conversation conversacion channel canal"],
        [["tasks"], "task tarea todo pendiente"],
        [["notes"], "note nota notebook cuaderno"],
        [["calendar"], "calendar calendario event evento meeting reunion cita appointment agenda"],
        [["drive"], "file archivo document documento folder carpeta drive pdf photo foto"],
        [["deploy"], "deploy deployment despliegue service servicio"],
        [["databases"], "database bbdd postgres mysql redis"],
        [["watch"], "monitor monitoring uptime monitorizacion"],
        [["games", "game-servers"], "minecraft game juego"]
    ] as const
).map(([apps, words]) => [apps, new Set(words.split(" "))] as const);

/** The device kinds the home app holds, as the concepts of `ENTITY_SYNONYMS`. */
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
    /** The kinds of hit that lead the answer, whichever app holds them. */
    readonly kinds: ReadonlySet<string>;
}

/** No leaning: every app is ranked on its words alone. */
export const NO_INTENT: SearchIntent = { kinds: new Set() };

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
    // The English word, as a pattern: it is a word of the language, not an app name.
    const sayHome = /\bhomes?\b/.test(core.normalizeSearchText(query));
    if (sayHome || has(HOME_WORDS) || has(DEVICE_WORDS)) return { kinds: HOME_KINDS };
    return NO_INTENT;
}

/** The apps a query names, empty when it names none. Pure. */
export function namedApps(query: string): ReadonlySet<string> {
    const words = core
        .normalizeSearchText(query)
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)
        .flatMap(forms);
    const apps = new Set<string>();
    for (const [named, vocabulary] of APP_WORDS)
        if (words.some((word) => vocabulary.has(word))) for (const app of named) apps.add(app);
    return apps;
}

/** Whether a hit is what the intent leans toward. */
export function leansTo(intent: SearchIntent, hit: { kind: string }): boolean {
    return intent.kinds.has(hit.kind);
}
