/**
 * Gree's cloud, as the fallback for a unit that does not answer on the network.
 *
 * Gree publishes no API. This is the protocol community projects use against
 * the servers the Gree+ app talks to:
 * `github.com/hass-gree/gree-climate` (`aiogree/cloud_api.py`,
 * `transport_mqtt.py`, `docs/protocol.md`), after `github.com/luc10/gree-api-client`.
 *
 * - **Sign-in and device list**: HTTPS to the account's region, the body
 *   AES-ECB sealed under the app's own key and signed with MD5. The list gives
 *   each unit's MAC and device key.
 * - **Control**: MQTT over TLS on port 1984, the account's user id and token as
 *   the credentials. A request is the same envelope as on the LAN, sealed V1
 *   with the unit's key, published on `request/<mac>`; the answer comes on
 *   `response/<mac>`.
 *
 * The app constants below are public values of the Gree+ app, not secrets of
 * this install. The account's password is never logged and never sent in clear.
 *
 * Server-only.
 */

import { z } from "zod";
import { connectAsync } from "mqtt";
import { DriverError } from "../drivers/contract";
import { openGree, sealGree } from "./gree-crypto";
import { GREE_REGIONS, type GreeRegion } from "./gree-regions";
import { createCipheriv, createDecipheriv, createHash, randomInt } from "node:crypto";

export { GREE_REGIONS, type GreeRegion };

export interface GreeAccount {
    readonly email: string;
    readonly password: string;
    readonly region: GreeRegion;
}

/** A unit as the account lists it. */
export interface GreeCloudUnit {
    /** As the cloud spells it, which is what its topics are named by. */
    readonly mac: string;
    readonly key: string;
    readonly name: string;
}

export interface GreeSession {
    readonly uid: number;
    readonly token: string;
    readonly units: readonly GreeCloudUnit[];
}

const APP_ID = "4920681951525131286";
const APP_HASH = "0fa513124aa97781d1f3f40d61ca1a89";
const BODY_KEY = Buffer.from("#G$&^jgfujy6ujxt", "utf8");
const HTTP_TIMEOUT_MS = 10_000;
const MQTT_PORT = 1984;
const MQTT_TIMEOUT_MS = 8_000;
/** A sign-in and its device list are reused this long; a refusal is not
 *  retried sooner than the shorter one, so a wrong password is not hammered. */
const SESSION_MS = 10 * 60_000;
const FAILED_MS = 5 * 60_000;

const md5 = (text: string) => createHash("md5").update(text, "utf8").digest("hex");

export function sealBody(text: string): string {
    const cipher = createCipheriv("aes-128-ecb", BODY_KEY, null);
    return Buffer.concat([cipher.update(text, "utf8"), cipher.final()]).toString("base64");
}

export function openBody(sealed: string): string {
    const cipher = createDecipheriv("aes-128-ecb", BODY_KEY, null);
    return Buffer.concat([cipher.update(sealed, "base64"), cipher.final()]).toString("utf8");
}

/** A request body with the app's signature over it and over `signed`. */
export function signedBody(
    payload: Readonly<Record<string, string | number>>,
    signed: readonly string[],
    now: Date
): Record<string, unknown> {
    const t = now.toISOString().slice(0, 19).replace("T", " ");
    const r = Math.floor(now.getTime() / 1000);
    return {
        api: { appId: APP_ID, r, t, vc: md5(`${APP_ID}_${APP_HASH}_${t}_${r}`) },
        datVc: md5(`${APP_HASH}_${signed.map((name) => payload[name]).join("_")}`),
        ...payload
    };
}

const unreachable = () => new DriverError("Gree's cloud could not be reached.", "unreachable");

async function call(
    region: GreeRegion,
    path: string,
    payload: Record<string, string | number>,
    signed: readonly string[],
    now = new Date()
): Promise<unknown> {
    try {
        const response = await fetch(`https://${GREE_REGIONS[region].api}.gree.com${path}`, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                Gaen1: "5ac2bdf935bcca70",
                Charset: "utf-8"
            },
            body: sealBody(JSON.stringify(signedBody(payload, signed, now))),
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
        });
        if (!response.ok) throw unreachable();
        const { enRes } = z.object({ enRes: z.string() }).parse(await response.json());
        return JSON.parse(openBody(enRes));
    } catch (caught) {
        if (caught instanceof DriverError) throw caught;
        throw unreachable();
    }
}

const loginSchema = z.object({ uid: z.number().int().positive(), token: z.string().min(1) });
const homesSchema = z.object({ home: z.array(z.object({ id: z.number() })).max(64) });
const roomsSchema = z.object({
    rooms: z.array(
        z.object({
            devs: z.array(
                z.object({
                    mac: z.string().regex(/^[0-9a-z]{1,32}$/i),
                    key: z.string(),
                    name: z.string().default("")
                })
            )
        })
    )
});

async function signIn(account: GreeAccount): Promise<GreeSession> {
    const now = new Date();
    const t = now.toISOString().slice(0, 19).replace("T", " ");
    const psw = md5(md5(md5(account.password) + account.password) + t);
    const answer = await call(
        account.region,
        "/App/UserLoginV2",
        { psw, t, user: account.email },
        ["user", "psw", "t"],
        now
    );
    const nested = (answer as { data?: unknown } | null)?.data;
    const signed = loginSchema.safeParse(answer).data ?? loginSchema.safeParse(nested).data;
    if (!signed) {
        throw new DriverError(
            "Gree did not accept that sign-in. Check the email, password and region of your Gree+ account.",
            "unauthorized"
        );
    }
    const { uid, token } = signed;
    const homes = homesSchema.safeParse(
        await call(account.region, "/App/GetHomes", { token, uid }, ["token", "uid"])
    );
    if (!homes.success) throw unreachable();
    const units: GreeCloudUnit[] = [];
    for (const home of homes.data.home) {
        const rooms = roomsSchema.safeParse(
            await call(
                account.region,
                "/App/GetDevsInRoomsOfHomeV2",
                { token, uid, homeId: home.id },
                ["token", "uid", "homeId"]
            )
        );
        if (!rooms.success) continue;
        for (const room of rooms.data.rooms)
            units.push(...room.devs.filter((one) => Buffer.byteLength(one.key) === 16));
    }
    return { uid, token, units };
}

const sessions = new Map<string, { at: number; value: Promise<GreeSession> }>();
const keyOf = (account: GreeAccount) =>
    `${account.region}|${account.email}|${md5(account.password)}`;

/** Sign in, or the sign-in from a few minutes ago. */
export function greeSession(account: GreeAccount): Promise<GreeSession> {
    const key = keyOf(account);
    const held = sessions.get(key);
    if (held && Date.now() - held.at < SESSION_MS) return held.value;
    const value = signIn(account);
    const entry = { at: Date.now(), value };
    sessions.set(key, entry);
    value.catch(() => {
        entry.at = Date.now() - SESSION_MS + FAILED_MS;
    });
    return value;
}

/** Publish one request for a unit and wait for the answer of this kind. */
export async function greeCloudRequest(
    account: GreeAccount,
    session: GreeSession,
    unit: GreeCloudUnit,
    inner: Record<string, unknown>,
    expect: string
): Promise<Record<string, unknown>> {
    const envelope = {
        cid: "app",
        i: 0,
        t: "pack",
        uid: session.uid,
        tcid: unit.mac,
        pack: sealGree(inner, unit.key, "v1").pack
    };
    let client;
    try {
        client = await connectAsync(
            `mqtts://${GREE_REGIONS[account.region].broker}.gree.com:${MQTT_PORT}`,
            {
                username: String(session.uid),
                password: session.token,
                clientId: `app_${randomInt(1_000_000_000, 9_999_999_999)}`,
                protocolVersion: 4,
                reconnectPeriod: 0,
                connectTimeout: MQTT_TIMEOUT_MS,
                rejectUnauthorized: true
            }
        );
    } catch {
        // A refused token is signed in afresh next time.
        sessions.delete(keyOf(account));
        throw unreachable();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const answered = new Promise<Record<string, unknown> | null>((resolve) => {
            timer = setTimeout(() => resolve(null), MQTT_TIMEOUT_MS);
            client.on("error", () => resolve(null));
            client.on("message", (topic, payload) => {
                if (topic.toLowerCase() !== `response/${unit.mac.toLowerCase()}`) return;
                try {
                    const outer = z.object({ pack: z.string().max(8192) }).parse(
                        JSON.parse(payload.toString("utf8"))
                    );
                    const opened = openGree(outer.pack, unit.key, "v1") as Record<
                        string,
                        unknown
                    > | null;
                    if (opened?.t === expect) resolve(opened);
                } catch {
                    // Not an answer to this request.
                }
            });
        });
        await client.subscribeAsync(`response/${unit.mac}/#`, { qos: 1 });
        await client.publishAsync(`request/${unit.mac}`, JSON.stringify(envelope), { qos: 1 });
        const answer = await answered;
        if (!answer) throw new DriverError("The air conditioner did not answer.", "unreachable");
        return answer;
    } catch (caught) {
        if (caught instanceof DriverError) throw caught;
        throw unreachable();
    } finally {
        clearTimeout(timer);
        client.end(true);
    }
}
