/**
 * The operator's Apple Developer account and what is made with it: the
 * distribution certificate (whose key is generated here and never leaves), the
 * app identifier and the ad hoc provisioning profile listing every registered
 * device.
 *
 * Everything is made on demand and kept, so `provision` is safe to call at any
 * time: it only asks Apple for what is missing, expiring or out of date.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { IOS_BUNDLE, type AccountView } from "./shared";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { certificateRequest, cmsContent, parsePlist } from "./apple-files";
import { AppleApiError, appleApi, type AppleApi, type AppleKey } from "./apple-api";
import { createHash, createPrivateKey, randomUUID, X509Certificate } from "node:crypto";

const ID = "default";
/** Made again this long before it runs out. */
const RENEW_MS = 30 * 24 * 60 * 60 * 1000;

export const accountInput = z.object({
    keyId: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{10}$/),
    issuerId: z.string().trim().toLowerCase().uuid(),
    p8: z
        .string()
        .trim()
        .max(4096)
        .refine((value) => {
            try {
                return createPrivateKey(value).asymmetricKeyType === "ec";
            } catch {
                return false;
            }
        })
});

function seal(secret: string) {
    const blob = encryptSecret(secret, loadEnv().POLARIS_MASTER_KEY);
    return { ciphertext: Buffer.from(blob.ciphertext), nonce: Buffer.from(blob.nonce), keyId: blob.keyId };
}

function unseal(ciphertext: Uint8Array, nonce: Uint8Array, keyId: string): string {
    return decryptSecret(
        { ciphertext: Buffer.from(ciphertext), nonce: Buffer.from(nonce), keyId },
        loadEnv().POLARIS_MASTER_KEY
    );
}

export function readAccount() {
    return prisma.appleDeveloperAccount.findUnique({ where: { id: ID } });
}

export type AccountRow = NonNullable<Awaited<ReturnType<typeof readAccount>>>;

export function appleKeyOf(row: AccountRow): AppleKey {
    return {
        keyId: row.keyId,
        issuerId: row.issuerId,
        p8: unseal(row.apiKeyCiphertext, row.apiKeyNonce, row.apiKeyKeyId)
    };
}

/** The certificate and its private key, for the signer only. */
export function signingIdentity(row: AccountRow): { certPem: string; keyPem: string } | null {
    if (!row.certPem || !row.certKeyCiphertext || !row.certKeyNonce || !row.certKeyKeyId) return null;
    return { certPem: row.certPem, keyPem: unseal(row.certKeyCiphertext, row.certKeyNonce, row.certKeyKeyId) };
}

/**
 * Keep a key, after Apple has accepted it. The same team's certificate and
 * profile are kept when only the key changed; another team's are dropped.
 */
export async function saveAccount(input: z.infer<typeof accountInput>): Promise<void> {
    await appleApi(input).check();
    const sealed = seal(input.p8);
    const key = {
        keyId: input.keyId,
        issuerId: input.issuerId,
        apiKeyCiphertext: sealed.ciphertext,
        apiKeyNonce: sealed.nonce,
        apiKeyKeyId: sealed.keyId,
        lastError: null
    };
    const held = await readAccount();
    if (held && held.issuerId !== input.issuerId) await removeAccount();
    await prisma.appleDeveloperAccount.upsert({ where: { id: ID }, create: { id: ID, ...key }, update: key });
}

/** Forget the account. Nothing is revoked at Apple, so installed apps keep working. */
export async function removeAccount(): Promise<void> {
    await prisma.$transaction([
        prisma.appleDeveloperAccount.deleteMany({}),
        // Registered with the account that is leaving.
        prisma.appleDevice.updateMany({ data: { appleId: null, status: "PENDING", inProfile: false } })
    ]);
}

export async function accountView(): Promise<AccountView | null> {
    const row = await readAccount();
    if (!row) return null;
    return {
        keyId: row.keyId,
        issuerId: row.issuerId,
        teamId: row.teamId,
        teamName: row.teamName,
        bundleIdentifier: row.bundleIdentifier,
        certExpiresAt: row.certExpiresAt?.toISOString() ?? null,
        profileExpiresAt: row.profileExpiresAt?.toISOString() ?? null,
        iphoneCount: row.iphoneCount,
        ipadCount: row.ipadCount,
        memberDevices: await prisma.appleDevice.count(),
        lastError: row.lastError
    };
}

const expiring = (date: Date | null): boolean => !date || date.getTime() - Date.now() < RENEW_MS;

/** An explicit app identifier belongs to one team in the world, so when the
 *  published one is another team's, this account gets one of its own. */
export function fallbackBundle(issuerId: string): string {
    return `${IOS_BUNDLE}.t${createHash("sha256").update(issuerId).digest("hex").slice(0, 10)}`;
}

async function appIdentifier(api: AppleApi, issuerId: string): Promise<{ id: string; identifier: string }> {
    const own = fallbackBundle(issuerId);
    for (const identifier of [IOS_BUNDLE, own]) {
        const found = await api.findBundleId(identifier);
        if (found) return { id: found.id, identifier };
    }
    try {
        return { id: (await api.createBundleId(IOS_BUNDLE)).id, identifier: IOS_BUNDLE };
    } catch (caught) {
        if (!(caught instanceof AppleApiError) || caught.status !== 409) throw caught;
    }
    return { id: (await api.createBundleId(own)).id, identifier: own };
}

/** What a provisioning profile says about itself. */
export function readProfile(content: string): { teamId: string; teamName: string; expiresAt: Date } {
    const profile = z
        .object({
            TeamIdentifier: z.array(z.string()).min(1),
            TeamName: z.string().default(""),
            ExpirationDate: z.string()
        })
        .parse(parsePlist(cmsContent(Buffer.from(content, "base64")).toString("utf8")));
    return {
        teamId: profile.TeamIdentifier[0]!,
        teamName: profile.TeamName,
        expiresAt: new Date(profile.ExpirationDate)
    };
}

async function run(): Promise<void> {
    const row = await readAccount();
    if (!row) return;
    const api = appleApi(appleKeyOf(row));
    const save = (data: Parameters<typeof prisma.appleDeveloperAccount.update>[0]["data"]) =>
        prisma.appleDeveloperAccount.update({ where: { id: ID }, data });

    let certResourceId = row.certResourceId;
    if (!certResourceId || !row.certKeyCiphertext || expiring(row.certExpiresAt)) {
        const request = certificateRequest("Polaris");
        const made = await api.createCertificate(request.csrPem);
        const certificate = new X509Certificate(
            Buffer.from(z.string().parse(made.attributes["certificateContent"]), "base64")
        );
        const key = seal(request.keyPem);
        certResourceId = made.id;
        // Written at once: Apple allows very few of these, so one made is never lost.
        await save({
            certResourceId,
            certPem: certificate.toString(),
            certExpiresAt: new Date(certificate.validTo),
            certKeyCiphertext: key.ciphertext,
            certKeyNonce: key.nonce,
            certKeyKeyId: key.keyId
        });
    }

    let { bundleResourceId } = row;
    if (!bundleResourceId) {
        const bundle = await appIdentifier(api, row.issuerId);
        // Calls ring with the app closed only when the profile carries push.
        await api.enableCapability(bundle.id, "PUSH_NOTIFICATIONS");
        bundleResourceId = bundle.id;
        await save({ bundleResourceId, bundleIdentifier: bundle.identifier });
    }

    // Members' devices not yet registered with this account (new, or a new account).
    let listed = await api.devices();
    const byUdid = new Map(listed.map((device) => [String(device.attributes["udid"]).toUpperCase(), device]));
    const mine = await prisma.appleDevice.findMany({ select: { id: true, udid: true, product: true } });
    let refused: unknown = null;
    for (const device of mine) {
        let known = byUdid.get(device.udid);
        if (!known) {
            try {
                known = await api.registerDevice(`Polaris ${device.product} ${device.udid.slice(-6)}`, device.udid);
                listed = [...listed, known];
            } catch (caught) {
                // One refused device (the year's limit) does not stop everybody else's.
                refused = caught;
                continue;
            }
        }
        await prisma.appleDevice.update({
            where: { id: device.id },
            data: { appleId: known.id, status: String(known.attributes["status"] ?? "ENABLED") }
        });
    }

    const family = (name: string) => listed.filter((device) => device.attributes["deviceClass"] === name).length;
    await save({ iphoneCount: family("IPHONE"), ipadCount: family("IPAD"), checkedAt: new Date() });

    const deviceIds = listed
        .filter((device) => (device.attributes["status"] ?? "ENABLED") === "ENABLED")
        .map((device) => device.id)
        .sort();
    if (deviceIds.length) {
        const fingerprint = createHash("sha256").update([certResourceId, "associated-domains", ...deviceIds].join()).digest("hex");
        if (!row.profileContent || row.profileFingerprint !== fingerprint || expiring(row.profileExpiresAt)) {
            // Here rather than with the identifier, so an account set up before
            // passkeys opened in the app gets it with its next profile.
            await api.enableCapability(bundleResourceId, "ASSOCIATED_DOMAINS");
            const profile = await api.createProfile({
                name: `Polaris ${randomUUID().slice(0, 8)}`,
                bundleResourceId,
                certificateId: certResourceId,
                deviceIds
            });
            const content = z.string().parse(profile.attributes["profileContent"]);
            const about = readProfile(content);
            await save({
                profileResourceId: profile.id,
                profileContent: content,
                profileFingerprint: fingerprint,
                profileExpiresAt: about.expiresAt,
                teamId: about.teamId,
                teamName: about.teamName
            });
            // Only once the new one is kept.
            if (row.profileResourceId) await api.deleteProfile(row.profileResourceId).catch(() => undefined);
        }
        await prisma.appleDevice.updateMany({ where: { appleId: { in: deviceIds } }, data: { inProfile: true } });
    }
    if (refused) throw refused;
}

let running: Promise<void> | null = null;
let queued: Promise<void> | null = null;

async function note(lastError: string | null): Promise<void> {
    await prisma.appleDeveloperAccount.updateMany({ data: { lastError, checkedAt: new Date() } });
}

/**
 * Bring Apple's side up to date. Coalesced: callers during a run share one more
 * run after it, which sees whatever they added. Never throws; what went wrong is
 * on the account for the administrator to read.
 */
export function provision(): Promise<void> {
    if (running) {
        queued ??= running.then(() => {
            queued = null;
            return provision();
        });
        return queued;
    }
    running = run()
        .then(
            () => note(null),
            (caught: unknown) => {
                console.error("[ios-install] provisioning failed", caught instanceof Error ? caught.message : "");
                return note((caught instanceof AppleApiError ? caught.detail : "unexpected").slice(0, 500));
            }
        )
        .catch(() => undefined)
        .finally(() => {
            running = null;
        });
    return running;
}
