/**
 * The few App Store Connect API calls an ad hoc install needs.
 *
 * - Tokens: ES256, at most 20 minutes, audience `appstoreconnect-v1`.
 *   https://developer.apple.com/documentation/appstoreconnectapi/generating-tokens-for-api-requests
 * - https://developer.apple.com/documentation/appstoreconnectapi/certificates
 *   (`DISTRIBUTION`: an Apple Distribution certificate, which signs ad hoc builds)
 * - https://developer.apple.com/documentation/appstoreconnectapi/bundle-ids
 * - https://developer.apple.com/documentation/appstoreconnectapi/bundle-id-capabilities
 * - https://developer.apple.com/documentation/appstoreconnectapi/devices
 * - https://developer.apple.com/documentation/appstoreconnectapi/profiles
 *   (`IOS_APP_ADHOC`; a profile cannot be edited, only replaced)
 */

import { z } from "zod";
import { createPrivateKey, sign } from "node:crypto";

const BASE = "https://api.appstoreconnect.apple.com";
const TOKEN_SECONDS = 15 * 60;
const TIMEOUT_MS = 30_000;
const MAX_PAGES = 10;

export interface AppleKey {
    readonly keyId: string;
    readonly issuerId: string;
    readonly p8: string;
}

export function appStoreConnectToken(key: AppleKey, nowMs: number): string {
    const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64url");
    const iat = Math.floor(nowMs / 1000);
    const head = encode({ alg: "ES256", kid: key.keyId, typ: "JWT" });
    const claims = encode({ iss: key.issuerId, iat, exp: iat + TOKEN_SECONDS, aud: "appstoreconnect-v1" });
    const signature = sign("sha256", Buffer.from(`${head}.${claims}`), {
        key: createPrivateKey(key.p8.trim()),
        dsaEncoding: "ieee-p1363"
    });
    return `${head}.${claims}.${signature.toString("base64url")}`;
}

/** What Apple refused, in Apple's own words. Holds nothing secret. */
export class AppleApiError extends Error {
    constructor(
        readonly status: number,
        readonly detail: string
    ) {
        super(`App Store Connect ${status}: ${detail}`);
    }
}

const resource = z.object({ id: z.string().min(1), attributes: z.record(z.string(), z.unknown()).default({}) });
export type AppleResource = z.infer<typeof resource>;

const one = z.object({ data: resource });
const many = z.object({
    data: z.array(resource),
    links: z.object({ next: z.string().optional() }).optional()
});
const refusal = z.object({
    errors: z.array(z.object({ title: z.string().optional(), detail: z.string().optional() }))
});

const link = (type: string, id: string) => ({ type, id });

export function appleApi(key: AppleKey, fetcher: typeof fetch = fetch) {
    async function call(method: string, url: string, body?: unknown): Promise<unknown> {
        const response = await fetcher(url.startsWith(`${BASE}/`) ? url : `${BASE}${url}`, {
            method,
            headers: {
                authorization: `Bearer ${appStoreConnectToken(key, Date.now())}`,
                ...(body ? { "content-type": "application/json" } : {})
            },
            body: body ? JSON.stringify(body) : undefined,
            redirect: "error",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        const answer = response.status === 204 ? null : await response.json().catch(() => null);
        if (response.ok) return answer;
        const parsed = refusal.safeParse(answer);
        const first = parsed.success ? parsed.data.errors[0] : undefined;
        throw new AppleApiError(response.status, first?.detail ?? first?.title ?? "no details");
    }

    async function list(path: string): Promise<AppleResource[]> {
        const found: AppleResource[] = [];
        let next: string | undefined = path;
        for (let page = 0; next && page < MAX_PAGES; page += 1) {
            // Only Apple's own next page is followed, with the token on it.
            if (page > 0 && !next.startsWith(`${BASE}/`)) break;
            const answer: z.infer<typeof many> = many.parse(await call("GET", next));
            found.push(...answer.data);
            next = answer.links?.next;
        }
        return found;
    }

    const create = async (path: string, data: unknown): Promise<AppleResource> =>
        one.parse(await call("POST", path, { data })).data;

    return {
        /** The smallest call there is, to learn whether the key works. */
        check: async (): Promise<void> => {
            await call("GET", "/v1/devices?limit=1");
        },
        devices: () => list("/v1/devices?filter[platform]=IOS&limit=200"),
        registerDevice: (name: string, udid: string) =>
            create("/v1/devices", { type: "devices", attributes: { name, platform: "IOS", udid } }),
        createCertificate: (csrContent: string) =>
            create("/v1/certificates", {
                type: "certificates",
                attributes: { certificateType: "DISTRIBUTION", csrContent }
            }),
        /** The filter matches prefixes, so the exact one is picked here. */
        findBundleId: async (identifier: string): Promise<AppleResource | null> => {
            const found = await list(`/v1/bundleIds?filter[identifier]=${encodeURIComponent(identifier)}&limit=200`);
            return found.find((entry) => entry.attributes["identifier"] === identifier) ?? null;
        },
        createBundleId: (identifier: string) =>
            create("/v1/bundleIds", {
                type: "bundleIds",
                attributes: { identifier, name: "Polaris", platform: "IOS" }
            }),
        /** Turns one capability on for the app identifier; already on is fine. */
        enableCapability: async (
            bundleResourceId: string,
            capabilityType: "PUSH_NOTIFICATIONS" | "ASSOCIATED_DOMAINS"
        ): Promise<void> => {
            try {
                await create("/v1/bundleIdCapabilities", {
                    type: "bundleIdCapabilities",
                    attributes: { capabilityType },
                    relationships: { bundleId: { data: link("bundleIds", bundleResourceId) } }
                });
            } catch (caught) {
                // Already on.
                if (!(caught instanceof AppleApiError) || caught.status !== 409) throw caught;
            }
        },
        createProfile: (input: {
            name: string;
            bundleResourceId: string;
            certificateId: string;
            deviceIds: readonly string[];
        }) =>
            create("/v1/profiles", {
                type: "profiles",
                attributes: { name: input.name, profileType: "IOS_APP_ADHOC" },
                relationships: {
                    bundleId: { data: link("bundleIds", input.bundleResourceId) },
                    certificates: { data: [link("certificates", input.certificateId)] },
                    devices: { data: input.deviceIds.map((id) => link("devices", id)) }
                }
            }),
        deleteProfile: async (id: string): Promise<void> => {
            await call("DELETE", `/v1/profiles/${encodeURIComponent(id)}`);
        }
    };
}

export type AppleApi = ReturnType<typeof appleApi>;
