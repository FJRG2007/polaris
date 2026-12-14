/**
 * What of an audit entry's metadata may leave the server.
 *
 * The writers are asked never to store a secret, and a survey of every
 * `recordAudit` call found none that does - the fields named after one carry a
 * boolean or a count ("was a password set", "how many secrets"). This is the
 * second line for the day one slips: whatever a field is called, a credential,
 * key material or a host path is replaced before the document is sent anywhere,
 * an administrator's screen and an export included.
 *
 * Pure, so the rules are asserted directly.
 */

/** What a removed value reads as. */
export const REDACTED = "[redacted]";

/** A field whose name says it holds a credential, judged by its words
 *  (`apiKey`, `api_key` and `api-key` alike) so `footprint` is not an `otp`.
 *  Its string or object value goes; a boolean or a number says whether, never
 *  what, and stays. */
const SECRET_WORDS = new Set([
    "token",
    "tokens",
    "secret",
    "secrets",
    "password",
    "passwd",
    "passphrase",
    "credential",
    "credentials",
    "cookie",
    "cookies",
    "jwk",
    "signature",
    "otp",
    "totp",
    "seed",
    "mnemonic",
    "bearer",
    "authorization",
    "dsn"
]);
const SECRET_PAIRS = new Set([
    "private key",
    "secret key",
    "api key",
    "access key",
    "recovery code",
    "recovery codes",
    "backup code",
    "backup codes",
    "connection string",
    "webhook url"
]);

function secretField(name: string): boolean {
    const words = name
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
    return words.some(
        (word, index) =>
            SECRET_WORDS.has(word) || (index > 0 && SECRET_PAIRS.has(`${words[index - 1]} ${word}`))
    );
}

/** A value that is a credential whatever its field is called. */
const SECRET_VALUE = [
    // A JSON Web Token.
    /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/,
    /^bearer\s+\S+/i,
    /-----BEGIN [A-Z ]+-----/,
    // A long unbroken run of key-like characters: an API key, a hex secret, a
    // base64 key. A UUID is an identifier and is let through below.
    /^(?=.*\d)[A-Za-z0-9_-]{40,}$/,
    /^(?=.*\d)(?=.*[A-Z])(?=.*[a-z])[A-Za-z0-9+/]{40,}={0,2}$/
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A path on the host's own disk, as opposed to one inside somebody's Drive. */
const HOST_PATH =
    /^(\/(var|srv|opt|etc|root|home|run|proc|tmp|usr|mnt|data|app|polaris)\/|[A-Za-z]:[\\/]|\\\\)/;

/** The deepest a document is walked; past it a branch is replaced whole. */
const MAX_DEPTH = 8;

function redactString(value: string): string {
    if (UUID.test(value)) return value;
    if (SECRET_VALUE.some((pattern) => pattern.test(value))) return REDACTED;
    if (HOST_PATH.test(value)) return REDACTED;
    // A URL keeps where it points, not who it signed in as or what its query
    // carried - a reset link or a signed download is a credential in the query.
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        try {
            const url = new URL(value);
            if (url.username || url.password || url.search) {
                url.username = "";
                url.password = "";
                url.search = "";
                return url.toString();
            }
        } catch {
            return value;
        }
    }
    return value;
}

function redactValue(value: unknown, depth: number): unknown {
    if (typeof value === "string") return redactString(value);
    if (value === null || typeof value !== "object") return value;
    if (depth >= MAX_DEPTH) return REDACTED;
    if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
        out[key] =
            secretField(key) &&
            (typeof item === "string" || (typeof item === "object" && item !== null))
                ? REDACTED
                : redactValue(item, depth + 1);
    }
    return out;
}

/** A parsed metadata document with every sensitive value replaced. */
export function redactAuditObject(metadata: unknown): unknown {
    return redactValue(metadata, 0);
}

/**
 * A stored metadata document, redacted and serialized again, or "" for none.
 * Something that is not JSON at all has no fields to judge it by, so it is
 * dropped rather than passed on as it came.
 */
export function redactAuditMetadata(raw: string | null | undefined): string {
    if (!raw || raw.trim() === "") return "";
    try {
        return JSON.stringify(redactAuditObject(JSON.parse(raw)));
    } catch {
        return "";
    }
}
