/**
 * Whether a public address leads to this Polaris or to some other machine.
 *
 * A port that answers from outside proves a forward exists, not where it goes:
 * with two Polaris boxes behind one router, the forward can land on the other
 * one and every check here would still go green. So the address is asked to
 * sign a fresh nonce on the instance challenge (`/api/instance/challenge`),
 * which only the holder of this instance's private key can do.
 *
 * Certificate trust is deliberately not what decides here: the answer is
 * checked by its Ed25519 signature, the request carries nothing but a random
 * nonce, and the machine that must be told apart from this one is exactly the
 * one whose certificate would not match. Server-only.
 */

import { z } from "zod";
import https from "node:https";
import { dashboardHosts } from "@/lib/domain-edge";
import { ensureInstanceIdentity } from "@/lib/instance-identity";
import { CHALLENGE_PATH, freshNonce, verifyChallenge } from "@polaris/core/instance-fallback";

/** "this" when the address signed as this instance, "other" when something else
 *  answered there, "unknown" when nothing could be asked. */
export type AddressOwner = "this" | "other" | "unknown";

const TIMEOUT_MS = 5_000;
const MAX_BODY = 4096;

const ChallengeAnswer = z.object({
    id: z.string().min(1).max(200),
    origin: z.string().min(1).max(500),
    nonce: z.string().min(1).max(200),
    signature: z.string().min(1).max(200)
});

interface Answer {
    readonly status: number;
    readonly body: string;
}

/** POST the nonce to `ip`:443 as `host`. Null when nothing answered. */
function askAddress(ip: string, host: string, nonce: string): Promise<Answer | null> {
    return new Promise((resolve) => {
        const payload = JSON.stringify({ nonce });
        const request = https.request(
            {
                host: ip,
                port: 443,
                method: "POST",
                path: CHALLENGE_PATH,
                servername: host,
                // See the file comment: the signature decides, not the certificate.
                rejectUnauthorized: false,
                timeout: TIMEOUT_MS,
                headers: {
                    host,
                    "content-type": "application/json",
                    "content-length": Buffer.byteLength(payload)
                }
            },
            (response) => {
                let body = "";
                response.setEncoding("utf8");
                response.on("data", (chunk: string) => {
                    body += chunk;
                    if (body.length > MAX_BODY) response.destroy();
                });
                response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
                response.on("error", () => resolve(null));
            }
        );
        request.on("timeout", () => request.destroy());
        request.on("error", () => resolve(null));
        request.end(payload);
    });
}

/**
 * Read an answer to the challenge. Pure, so the rules can be asserted: a valid
 * signature over our nonce by our key is this instance; a refusal that says
 * nothing about who answered (rate limit, server error) is unknown; anything
 * else that answered - another instance's signature, a forged one, another
 * machine's 404 - is somebody else.
 */
export async function judgeAnswer(
    answer: Answer | null,
    own: { id: string; publicKey: string },
    nonce: string
): Promise<AddressOwner> {
    if (!answer) return "unknown";
    if (answer.status === 429 || answer.status >= 500) return "unknown";
    if (answer.status !== 200) return "other";
    let parsed: z.infer<typeof ChallengeAnswer>;
    try {
        const result = ChallengeAnswer.safeParse(JSON.parse(answer.body));
        if (!result.success) return "other";
        parsed = result.data;
    } catch {
        return "other";
    }
    if (parsed.id !== own.id || parsed.nonce !== nonce) return "other";
    const record = { id: own.id, publicKey: own.publicKey, addresses: [] };
    return (await verifyChallenge(record, parsed.origin, nonce, parsed.signature))
        ? "this"
        : "other";
}

/** Who answers on `ip` for this instance's public dashboard name. */
export async function addressOwner(ip: string): Promise<AddressOwner> {
    const [identity, hosts] = await Promise.all([
        ensureInstanceIdentity().catch(() => null),
        dashboardHosts().catch(() => [] as string[])
    ]);
    // Without a public name the edge has no route to ask on, so a 404 would
    // measure the edge, not the machine.
    const host = hosts[0];
    if (!identity || !host) return "unknown";
    const nonce = freshNonce();
    return judgeAnswer(await askAddress(ip, host, nonce), identity, nonce);
}
