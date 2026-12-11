/**
 * The instance's wildcard certificate for `<name>.onpolaris.app` and everything
 * under it, ordered by this instance over DNS-01 with Polaris Cloud publishing the
 * challenge answer.
 *
 * The CSR and the private key never leave this machine: the service only ever sees
 * the 43-character challenge digest, publishes it at `_acme-challenge.<name>` for a
 * few minutes and takes it away. One wildcard covers every app name under the
 * instance, so app names never reach the certificate transparency logs, and a new
 * app is served over trusted HTTPS the moment it has a name.
 *
 * The order is the same code the deploy-base wildcard uses (`orderDns01Certificate`)
 * and it is published the same way (`publishCertificateFiles`, through
 * `writeDynamicFile`), under file names of its own so the two never fight.
 */

import { join } from "node:path";
import { X509Certificate } from "node:crypto";
import { NO_ROUTES_FILE } from "@polaris/core";
import { readFile, unlink } from "node:fs/promises";
import type { Dns01Provider } from "@/lib/tls/dns01";
import { acmeChallengeResponseSchema } from "./contract";
import { cloudCall, type CloudCredential } from "./client";
import { orderDns01Certificate } from "@/lib/tls/acme-dns01";
import { dynamicDir, writeDynamicFile } from "@/lib/traefik-dynamic";
import { publishCertificateFiles, type CertificateFiles } from "@/lib/wildcard-cert-service";

export const CLOUD_CERT_FILES: CertificateFiles = {
    crt: "polaris-cloud.crt",
    key: "polaris-cloud.key",
    tls: "polaris-cloud.yml"
};

/** The DNS-01 answers for the instance's own name, published by Polaris Cloud. */
export function polarisCloudDns01(credential: CloudCredential): Dns01Provider {
    return {
        kind: "polaris-cloud",
        present: async (name, value) => {
            const created = await cloudCall({
                method: "POST",
                path: "/acme/challenges",
                body: { fqdn: name, value },
                credential,
                schema: acmeChallengeResponseSchema
            });
            return created.id;
        },
        cleanup: async (handle) => {
            await cloudCall({
                method: "DELETE",
                path: `/acme/challenges/${encodeURIComponent(handle)}`,
                credential
            });
        }
    };
}

/** When the certificate on disk for `hostname` expires, or null when there is none
 *  that covers both the name and its apps. */
export async function cloudCertificateExpiry(hostname: string): Promise<number | null> {
    try {
        const pem = await readFile(join(dynamicDir(), CLOUD_CERT_FILES.crt), "utf8");
        const cert = new X509Certificate(pem);
        if (!cert.checkHost(hostname) || !cert.checkHost(`app.${hostname}`)) return null;
        return new Date(cert.validTo).getTime();
    } catch {
        return null;
    }
}

/** Order the wildcard for `hostname` and publish it to the edge. Throws on failure;
 *  a certificate already on disk keeps serving until a later order succeeds. */
export async function orderCloudCertificate(
    credential: CloudCredential,
    hostname: string
): Promise<number> {
    const { certificate, key } = await orderDns01Certificate({
        names: [`*.${hostname}`, hostname],
        provider: polarisCloudDns01(credential)
    });
    await publishCertificateFiles(CLOUD_CERT_FILES, certificate, key);
    return new Date(new X509Certificate(certificate).validTo).getTime();
}

/** Take the certificate off the edge, after unlinking. The routing file is replaced
 *  with an empty one first (an empty or missing-target file would freeze the edge),
 *  then the certificate and key are removed. */
export async function removeCloudCertificate(): Promise<void> {
    await writeDynamicFile(CLOUD_CERT_FILES.tls, NO_ROUTES_FILE).catch(() => undefined);
    await Promise.all(
        [CLOUD_CERT_FILES.crt, CLOUD_CERT_FILES.key].map((file) =>
            unlink(join(dynamicDir(), file)).catch(() => undefined)
        )
    );
}
