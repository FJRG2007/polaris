/**
 * LG ThinQ Connect's events: what an appliance reports, the moment it does.
 *
 * As LG's SDK does it (github.com/thinq-connect/pythinqconnect,
 * `mqtt_client.py` and `thinq_api.py`, the library Home Assistant's `lg_thinq`
 * integration uses): ask `GET route` for the broker, register the client
 * (`POST client`), have LG sign a certificate for a key made here
 * (`POST client/certificate`), ask for each appliance's events
 * (`POST event/<device>/subscribe`) and listen on the topic the certificate
 * names, over MQTT with that certificate. LG's broker is AWS IoT, whose
 * certificate the system's roots already vouch for.
 *
 * Controls are not sent here: LG offers no such message, only the request.
 *
 * Server-only.
 */

import mqtt from "mqtt";
import { z } from "zod";
import * as thinq from "./thinq-api";
import { DriverError } from "../drivers/contract";
import { generateKeyPair, sign } from "node:crypto";

/** How often the subscriptions are asked for again, which also takes in an
 *  appliance added since (`MQTT_SUBSCRIPTION_INTERVAL`). */
const RESUBSCRIBE_MS = 24 * 60 * 60 * 1000;
const CONNECT_MS = 15_000;
const KEEPALIVE_S = 30;

/** `CLIENT_BODY`. */
const CLIENT_BODY = { type: "MQTT", "service-code": "SVC202", "device-type": "607", allowExist: true };

const routeSchema = z.object({ mqttServer: z.string().min(1) });
const certificateSchema = z.object({
    result: z.object({
        certificatePem: z.string().min(1),
        subscriptions: z.array(z.string().min(1)).min(1)
    })
});
const messageSchema = z.object({ deviceId: z.string().min(1).max(200) });

/** One DER element. */
function der(tag: number, ...parts: Buffer[]): Buffer {
    const body = Buffer.concat(parts);
    const length: number[] = [];
    for (let rest = body.length; rest > 0; rest >>= 8) length.unshift(rest & 0xff);
    const head =
        body.length < 128 ? [tag, body.length] : [tag, 0x80 | length.length, ...length];
    return Buffer.concat([Buffer.from(head), body]);
}

const SEQUENCE = 0x30;
/** 2.5.4.3, the common name. */
const COMMON_NAME = Buffer.from("0603550403", "hex");
/** 1.2.840.113549.1.1.13, sha512WithRSAEncryption, and its NULL. */
const SHA512_RSA = Buffer.from("06092a864886f70d01010d0500", "hex");

/**
 * A new key and the certificate request for it (PKCS #10, RFC 2986), as LG
 * takes one: the DER in base64 with no PEM lines. Node makes keys but no
 * requests, so the few elements of one are written here.
 */
export async function thinqCertificateRequest(): Promise<{ key: string; csr: string }> {
    const pair = await new Promise<{ publicKey: Buffer; privateKey: string }>((resolve, reject) => {
        generateKeyPair(
            "rsa",
            {
                modulusLength: 2048,
                publicKeyEncoding: { type: "spki", format: "der" },
                privateKeyEncoding: { type: "pkcs8", format: "pem" }
            },
            (error, publicKey, privateKey) =>
                error ? reject(error) : resolve({ publicKey, privateKey })
        );
    });
    const subject = der(
        SEQUENCE,
        der(0x31, der(SEQUENCE, COMMON_NAME, der(0x0c, Buffer.from("lg_thinq"))))
    );
    const info = der(
        SEQUENCE,
        Buffer.from([0x02, 0x01, 0x00]),
        subject,
        pair.publicKey,
        der(0xa0)
    );
    const signature = sign("sha512", info, pair.privateKey);
    const request = der(
        SEQUENCE,
        info,
        der(SEQUENCE, SHA512_RSA),
        der(0x03, Buffer.from([0]), signature)
    );
    return { key: pair.privateKey, csr: request.toString("base64") };
}

/** Ask for every appliance's events. Throws when none would be given; true when
 *  every one was. */
async function subscribeAll(keys: thinq.ThinqCredentials): Promise<boolean> {
    const devices = await thinq.thinqDevices(keys);
    const asked = await Promise.allSettled(
        devices.map((device) => thinq.thinqEventSubscribe(keys, device.deviceId))
    );
    const refused = asked.filter((each) => each.status === "rejected");
    if (refused.length > 0 && refused.length === asked.length) throw refused[0]!.reason;
    return refused.length === 0;
}

/**
 * Hear the account's appliances. `changed` names the one that reported;
 * `covered` says once that every appliance's events are asked for. Resolves
 * when the connection closes or `signal` aborts; rejects when it cannot be
 * opened.
 */
export async function listenThinq(
    keys: thinq.ThinqCredentials,
    changed: (deviceId: string) => void,
    signal: AbortSignal,
    covered: (every: boolean) => void
): Promise<void> {
    const route = routeSchema.safeParse(await thinq.thinqCall(keys, "GET", "route"));
    if (!route.success) throw unexpected();
    await thinq.thinqCall(keys, "POST", "client", CLIENT_BODY);
    const { key, csr } = await thinqCertificateRequest();
    const issued = certificateSchema.safeParse(
        await thinq.thinqCall(keys, "POST", "client/certificate", {
            "service-code": "SVC202",
            csr
        })
    );
    if (!issued.success) throw unexpected();
    const every = await subscribeAll(keys);
    if (signal.aborted) return;

    const host = route.data.mqttServer.replace("mqtts://", "").split(":")[0]!;
    const client = mqtt.connect(`mqtts://${host}:8883`, {
        clientId: thinq.thinqClientId(keys.token),
        key,
        cert: issued.data.result.certificatePem,
        protocolVersion: 4,
        clean: true,
        keepalive: KEEPALIVE_S,
        connectTimeout: CONNECT_MS,
        // Opened again by whoever holds it, with a certificate of its own.
        reconnectPeriod: 0
    });
    let resubscribe: ReturnType<typeof setInterval> | undefined;
    let abort: (() => void) | undefined;
    try {
        await new Promise<void>((resolve, reject) => {
            let open = false;
            const failed = () => {
                if (open) resolve();
                else reject(new DriverError("LG ThinQ could not be reached.", "unreachable"));
            };
            client.once("connect", () => {
                client.subscribe(
                    issued.data.result.subscriptions[0]!,
                    { qos: 1 },
                    (error, granted) => {
                        if (error || !granted?.some((grant) => grant.qos !== 128)) return failed();
                        open = true;
                        covered(every);
                    }
                );
            });
            client.on("message", (_topic, payload) => {
                let body: unknown;
                try {
                    body = JSON.parse(payload.toString("utf8"));
                } catch {
                    return;
                }
                const message = messageSchema.safeParse(body);
                if (message.success) changed(message.data.deviceId);
            });
            client.on("error", failed);
            client.on("close", failed);
            abort = () => resolve();
            signal.addEventListener("abort", abort, { once: true });
            resubscribe = setInterval(() => {
                void subscribeAll(keys).catch(() => undefined);
            }, RESUBSCRIBE_MS);
            resubscribe.unref?.();
        });
    } finally {
        if (resubscribe) clearInterval(resubscribe);
        if (abort) signal.removeEventListener("abort", abort);
        client.removeAllListeners();
        client.on("error", () => undefined);
        client.end(true);
    }
}

function unexpected(): DriverError {
    return new DriverError("LG ThinQ answered with something unexpected.", "refused");
}
