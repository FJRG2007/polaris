/**
 * What an Azure resource has deployed, kept per key for the picker, so a
 * deployment made after the key was saved appears without saving it again.
 * Stale-while-revalidate like Bedrock's list (`bedrock-list.ts`): the picker
 * never waits on Azure. A list that cannot be read (an Entra application that
 * may chat and not list) leaves the names stored with the key. Held in this
 * process, at most `KEPT_MOST` lists.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { listAzureDeployments } from "@/lib/polar/cloud-models";
import { readCloudSecret } from "@/lib/agents/cloud-credentials";

const READ_MS = 10 * 60 * 1000;
const KEPT_MOST = 500;
const MOST_NAMES = 200;

const kept = new Map<string, { names: readonly string[] | null; until: number }>();
const reading = new Set<string>();

type Reader = typeof listAzureDeployments;

/**
 * The deployments to offer for this key: what the resource last listed, else
 * the ones stored with it. Starts a read when one is due; never waits.
 */
export function azureDeploymentsFor(secret: string, read: Reader = listAzureDeployments): readonly string[] {
    const credential = readCloudSecret(secret);
    if (credential?.provider !== "azure") return [];
    // Never the key itself.
    const slot = createHash("sha256").update(secret).digest("hex").slice(0, 24);
    const entry = kept.get(slot);
    if ((!entry || entry.until <= Date.now()) && !reading.has(slot)) {
        reading.add(slot);
        void read(credential)
            .then((listed) => listed.names)
            .catch(() => null)
            .then((names) => {
                if (kept.size >= KEPT_MOST && !kept.has(slot)) {
                    const oldest = kept.keys().next().value;
                    if (oldest !== undefined) kept.delete(oldest);
                }
                kept.set(slot, { names: names?.slice(0, MOST_NAMES) ?? entry?.names ?? null, until: Date.now() + READ_MS });
            })
            .finally(() => reading.delete(slot));
    }
    return entry?.names?.length ? entry.names : credential.deployments;
}

/** Forget every kept list (tests). */
export function forgetAzureLists(): void {
    kept.clear();
    reading.clear();
}
