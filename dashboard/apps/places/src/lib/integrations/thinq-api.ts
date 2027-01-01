/**
 * LG's ThinQ Connect API, as much of it as Places needs: the devices on an
 * account, each one's profile and state, and a control request.
 *
 * Everything here is from LG's own ThinQ Connect material: their developer
 * documentation (thinq.developer.lge.com, "ThinQ Connect") for the Personal
 * Access Token and the device API, and their official SDK
 * (github.com/thinq-connect, Apache-2.0, LG Electronics) for the exact
 * requests:
 *
 * - `https://api-<region>.lgthinq.com/` with the region from the account's
 *   country (`thinq-regions`).
 * - Headers on every request: `Authorization: Bearer <PAT>`, `x-country`,
 *   `x-message-id` (22 characters of URL-safe base64 from a random UUID),
 *   `x-client-id`, `x-api-key` (the public key LG's SDK ships with) and
 *   `x-service-phase: OP`. A control request adds `x-conditional-control`.
 * - `GET devices`, `GET devices/{id}/profile`, `GET devices/{id}/state`,
 *   `POST devices/{id}/control`. A success answers `{ response }`, a failure
 *   `{ error: { code, message } }` with LG's four-digit codes.
 *
 * The client id is one per account and stable: LG asks for a distinct id per
 * client and warns that making too many can get calls blocked, so it is
 * derived from the token rather than drawn fresh on every start.
 *
 * Server-only.
 */

import { z } from "zod";
import { thinqRegion } from "./thinq-regions";
import { DriverError } from "../drivers/contract";
import { createHash, randomUUID } from "node:crypto";

/** The API key LG's own SDK sends with every request. Not a credential: it is
 *  the same for every client, published in LG's open-source SDK, and names the
 *  ThinQ Connect service rather than anybody's account - the account is the
 *  token. */
const API_KEY = "v6GFvkweNo7DK7yD3ylIZ9w52aKBU0eJ7wLXkSR3";
const TIMEOUT_MS = 15_000;

export interface ThinqCredentials {
    readonly token: string;
    readonly country: string;
}

/** The client id for one token: a UUID-shaped hash of it, so the same account
 *  is the same client across restarts and nothing extra is stored. */
export function thinqClientId(token: string): string {
    const hex = createHash("sha256").update(`polaris-thinq-client:${token}`).digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** A message id as LG's SDK makes one. */
export function thinqMessageId(): string {
    const bytes = Buffer.from(randomUUID().replace(/-/g, ""), "hex");
    return bytes.toString("base64url").slice(0, 22);
}

export function thinqBaseUrl(country: string): string {
    const region = thinqRegion(country);
    if (!region) {
        throw new DriverError(
            "LG ThinQ does not serve that country. Pick the country your LG account was made in.",
            "unauthorized"
        );
    }
    return `https://api-${region}.lgthinq.com/`;
}

/** A device the account lists that is not connected to ThinQ, and one it no
 *  longer lists: a single appliance's state, never the account's. */
export const THINQ_DEVICE_OFFLINE = "The appliance is not connected to LG ThinQ right now.";
export const THINQ_DEVICE_GONE = "LG ThinQ no longer lists that appliance.";

/** LG's 1207: the events were asked for before. */
const THINQ_ALREADY_SUBSCRIBED = "LG ThinQ already sends that appliance's events.";

/** LG's NOT_SUPPORTED_COUNTRY: the country sent is one ThinQ serves, but not
 *  the one the token's account belongs to. The picked country has to match the
 *  account, not the reader's whereabouts. */
export const THINQ_COUNTRY_MISMATCH =
    "LG says the token's account is not in the country picked. Pick the country your LG account was made in, which can differ from where you are now, and connect again.";

/** LG's codes, by what each means here. From the error list in LG's SDK. */
const TOKEN_CODES = new Set(["1103", "1218", "1302", "1303", "1202", "1301"]);
const SCOPE_CODES = new Set(["1305", "1309"]);
const DEVICE_OFF_CODES = new Set(["1222"]);
const DEVICE_GONE_CODES = new Set(["1205", "1212", "1213", "1217", "1224"]);

/** What a control request was refused for, where the appliance's own state
 *  is the reason, in a sentence that says what to do. */
const STATE_REFUSALS: Readonly<Record<string, string>> = {
    "2301": "Remote control is switched off on the appliance. Turn it on at the appliance, then try again.",
    "2302": "The appliance cannot do that in the state it is in now.",
    "2303": "The appliance is reporting an error. Check it, then try again.",
    "2304": "The appliance is switched off. Switch it on first.",
    "2305": "The appliance cannot do that in the mode it is in now."
};

function failureFor(code: string): DriverError {
    if (TOKEN_CODES.has(code)) {
        return new DriverError(
            "LG refused the access token. It may have expired or been deleted. Make a new one and connect again.",
            "unauthorized"
        );
    }
    if (SCOPE_CODES.has(code)) {
        return new DriverError(
            "The access token is missing a permission Polaris needs. Make a new one with every permission checked.",
            "unauthorized"
        );
    }
    if (code === "1308") {
        return new DriverError(
            "The access token is not allowed to control devices. Make a new one with device control checked.",
            "refused"
        );
    }
    if (code === "1304") {
        return new DriverError(
            "LG needs you to accept its terms in the LG ThinQ app before Polaris can connect.",
            "lapsed"
        );
    }
    // LG's SDK names 1307 NOT_SUPPORTED_COUNTRY; the name is matched too in
    // case an answer carries it instead of the number.
    if (code === "1307" || code === "NOT_SUPPORTED_COUNTRY") {
        return new DriverError(THINQ_COUNTRY_MISMATCH, "unauthorized");
    }
    if (code === "1306") {
        return new DriverError(
            "LG is limiting requests from this account. Try again in a few minutes.",
            "unreachable"
        );
    }
    if (code === "1207") return new DriverError(THINQ_ALREADY_SUBSCRIBED, "refused");
    if (DEVICE_OFF_CODES.has(code)) {
        return new DriverError(THINQ_DEVICE_OFFLINE, "unreachable");
    }
    if (DEVICE_GONE_CODES.has(code)) {
        return new DriverError(THINQ_DEVICE_GONE, "refused");
    }
    const state = STATE_REFUSALS[code];
    if (state) return new DriverError(state, "refused");
    if (code === "2000" || code === "2209" || code === "2210" || code === "2212") {
        return new DriverError("LG ThinQ is busy. Try again in a moment.", "unreachable");
    }
    return new DriverError("LG ThinQ refused the request.", "refused");
}

const envelopeSchema = z.object({
    response: z.unknown().optional(),
    error: z
        .object({
            code: z.union([z.string(), z.number()]).optional(),
            message: z.string().optional()
        })
        .optional()
});

export async function thinqCall(
    credentials: ThinqCredentials,
    method: "GET" | "POST",
    path: string,
    body?: unknown
): Promise<unknown> {
    const base = thinqBaseUrl(credentials.country);
    let response: Response;
    try {
        response = await fetch(`${base}${path}`, {
            method,
            cache: "no-store",
            signal: AbortSignal.timeout(TIMEOUT_MS),
            headers: {
                Authorization: `Bearer ${credentials.token}`,
                "x-country": credentials.country,
                "x-message-id": thinqMessageId(),
                "x-client-id": thinqClientId(credentials.token),
                "x-api-key": API_KEY,
                "x-service-phase": "OP",
                ...(method === "POST" ? { "x-conditional-control": "true" } : {}),
                ...(body !== undefined ? { "Content-Type": "application/json" } : {})
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
    } catch {
        throw new DriverError(
            "LG ThinQ could not be reached. Try again in a moment.",
            "unreachable"
        );
    }
    let payload: unknown = null;
    try {
        payload = JSON.parse(await response.text()) as unknown;
    } catch {
        payload = null;
    }
    const parsed = envelopeSchema.safeParse(payload);
    const code = parsed.success ? parsed.data.error?.code : undefined;
    if (response.ok && parsed.success && !parsed.data.error) return parsed.data.response;
    if (code !== undefined) throw failureFor(String(code));
    if (response.status === 401 || response.status === 403) throw failureFor("1103");
    if (response.status === 429) throw failureFor("1306");
    if (response.status >= 500) throw failureFor("2000");
    throw new DriverError("LG ThinQ answered with something unexpected.", "refused");
}

const deviceSchema = z.object({
    deviceId: z.string().min(1).max(200),
    deviceInfo: z
        .object({
            deviceType: z.string().max(80).default(""),
            modelName: z.string().max(120).optional(),
            alias: z.string().max(200).optional()
        })
        .passthrough()
});

export type ThinqDevice = z.infer<typeof deviceSchema>;

/** Every device on the account. Entries that are not shaped as a device are
 *  skipped rather than failing the whole list. */
export async function thinqDevices(credentials: ThinqCredentials): Promise<ThinqDevice[]> {
    const body = await thinqCall(credentials, "GET", "devices");
    if (!Array.isArray(body)) {
        throw new DriverError("LG ThinQ answered with something unexpected.", "refused");
    }
    return body.flatMap((item) => {
        const parsed = deviceSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
    });
}

export async function thinqProfile(credentials: ThinqCredentials, deviceId: string) {
    return thinqCall(credentials, "GET", `devices/${encodeURIComponent(deviceId)}/profile`);
}

export async function thinqState(credentials: ThinqCredentials, deviceId: string) {
    return thinqCall(credentials, "GET", `devices/${encodeURIComponent(deviceId)}/state`);
}

/** Ask for an appliance's events (`async_post_event_subscribe`), for as long as
 *  LG's SDK asks for them. Already asked for is as good. */
export async function thinqEventSubscribe(
    credentials: ThinqCredentials,
    deviceId: string
): Promise<void> {
    try {
        await thinqCall(credentials, "POST", `event/${encodeURIComponent(deviceId)}/subscribe`, {
            expire: { unit: "HOUR", timer: 4464 }
        });
    } catch (caught) {
        if (caught instanceof DriverError && caught.message === THINQ_ALREADY_SUBSCRIBED) return;
        throw caught;
    }
}

export async function thinqControl(
    credentials: ThinqCredentials,
    deviceId: string,
    body: Record<string, unknown>
): Promise<void> {
    await thinqCall(credentials, "POST", `devices/${encodeURIComponent(deviceId)}/control`, body);
}
