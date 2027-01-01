/**
 * Whether the password in a sign-in is one everybody already has.
 *
 * Read only from requests that hand over credentials - to an address people sign in, sign
 * up or change a password at - and only up to a small size, so an upload never waits here.
 * The password stays in this process: the breach service is sent the first five characters
 * of its hash (`pwned-passwords.ts`), and nothing is logged or kept but whether it was
 * known, under a hash keyed with a value that dies with the process.
 *
 * Anything unexpected - a body too large, a format it does not read, a service that does
 * not answer - lets the request on untouched. This looks for a bad password; it must never
 * be why a good one does not work.
 */

import type { IncomingMessage } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { isLoginAttempt, passwordBreachCount } from "@polaris/core";

/** Tells the service that the password it is about to read is public. */
export const LEAKED_PASSWORD_HEADER = "x-polaris-leaked-password";

/** A sign-in is a few hundred bytes. */
const BODY_MAX = 64 * 1024;
/** How long a visitor is kept waiting for the answer. */
const LOOKUP_MS = 1500;
const KNOWN_MAX = 5000;
const KNOWN_MS = 60 * 60 * 1000;

const FIELDS = new Set([
    "password",
    "passwd",
    "pass",
    "pwd",
    "user_password",
    "userpassword",
    "login_password",
    "new_password",
    "newpassword",
    "new-password",
    "current_password",
    "currentpassword"
]);

/** Addresses that take a new password rather than an existing one. */
const NEW_PASSWORD = /(?:sign-?_?up|register|registration|reset-?_?password|change-?_?password|set-?_?password)(?:\/[^/]*)?\/?$/i;

const seal = randomBytes(32);
const known = new Map<string, { readonly leaked: boolean; readonly until: number }>();

/** Whether a request is one that carries credentials worth looking at. */
export function carriesCredentials(
    req: Pick<IncomingMessage, "method" | "headers">,
    path: string,
    named: readonly string[]
): boolean {
    if ((req.method ?? "").toUpperCase() !== "POST") return false;
    if (!isLoginAttempt("POST", path, named) && !NEW_PASSWORD.test(path)) return false;
    const type = String(req.headers["content-type"] ?? "").toLowerCase();
    if (!type.startsWith("application/x-www-form-urlencoded") && !type.includes("json"))
        return false;
    if (req.headers["content-encoding"]) return false;
    const length = Number(req.headers["content-length"]);
    // Without a length there is no telling how much is coming, so it is left alone.
    return Number.isInteger(length) && length > 0 && length <= BODY_MAX;
}

/** The password in a sign-in's body, or null. */
export function passwordIn(body: string, contentType: string): string | null {
    const found = (name: string, value: unknown): string | null =>
        FIELDS.has(name.toLowerCase()) && typeof value === "string" && value !== "" ? value : null;
    if (contentType.toLowerCase().includes("json")) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(body);
        } catch {
            return null;
        }
        return inObject(parsed, found, 0);
    }
    for (const [name, value] of new URLSearchParams(body)) {
        // `user[password]`, as several frameworks name it.
        const inner = /\[([^\][]+)\]$/.exec(name)?.[1] ?? name;
        const hit = found(inner, value);
        if (hit) return hit;
    }
    return null;
}

/** Two levels down is as far as sign-ins nest it (`{"user":{"password":...}}`). */
function inObject(
    value: unknown,
    found: (name: string, value: unknown) => string | null,
    depth: number
): string | null {
    if (!value || typeof value !== "object" || depth > 2) return null;
    for (const [name, inner] of Object.entries(value)) {
        const hit = found(name, inner) ?? inObject(inner, found, depth + 1);
        if (hit) return hit;
    }
    return null;
}

/** Whether it is public. Not knowing is a no. */
export async function isLeaked(
    password: string,
    ask: (password: string, signal: AbortSignal) => Promise<number | null> = passwordBreachCount
): Promise<boolean> {
    const key = createHmac("sha256", seal).update(password).digest("base64");
    const held = known.get(key);
    if (held && held.until > Date.now()) return held.leaked;
    const count = await ask(password, AbortSignal.timeout(LOOKUP_MS)).catch(() => null);
    if (count === null) return false;
    known.delete(key);
    if (known.size >= KNOWN_MAX) {
        const oldest = known.keys().next();
        if (!oldest.done) known.delete(oldest.value);
    }
    known.set(key, { leaked: count > 0, until: Date.now() + KNOWN_MS });
    return count > 0;
}

/** The whole body, or null when the sender went away or sent more than it said. */
export function readBody(req: IncomingMessage): Promise<Buffer | null> {
    return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > BODY_MAX) {
                req.destroy();
                resolve(null);
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", () => resolve(null));
        req.on("close", () => resolve(null));
    });
}
