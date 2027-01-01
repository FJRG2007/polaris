/**
 * Which platform is being read and what it takes to read it: the one place that
 * knows a Coolify key from a cluster's access file. Nothing given here is kept.
 *
 * Server-only.
 */

import { readCoolify } from "./coolify";
import { readDokploy } from "./dokploy";
import { PlatformRefusal } from "./http";
import { readCaprover } from "./caprover";
import { readContainers } from "./containers";
import type { PlatformPlan } from "./plan";
import { readPortainer } from "./portainer";
import { platformAddress } from "./address";
import { readKubernetes } from "./kubernetes";
import type { PlatformAccess } from "./schema";
import { readKamal, KAMAL_FILES } from "./kamal";
import { repoReaderFor } from "../repository-access";

export async function readPlatform(
    access: PlatformAccess,
    values: Readonly<Record<string, string>>,
    reader: { readonly id: string; readonly isAdmin: boolean }
): Promise<PlatformPlan> {
    // A server on this network is reached for an administrator only.
    const reach = { allowPrivate: reader.isAdmin };
    const plan =
        access.kind === "containers"
            ? await readContainers(access.serverId, values, reader)
            : await read(access, values, reader.id, reach);
    if (plan.projects.length === 0) throw new PlatformRefusal("empty");
    return plan;
}

async function read(
    access: Exclude<PlatformAccess, { kind: "containers" }>,
    values: Readonly<Record<string, string>>,
    readerId: string,
    reach: { readonly allowPrivate: boolean }
): Promise<PlatformPlan> {
    if (access.kind === "kubernetes") return readKubernetes(access.file, values, reach);
    if (access.kind === "kamal") {
        const repo = await repoReaderFor(readerId, access.repository, access.branch).catch(() => null);
        if (!repo) throw new PlatformRefusal("repository");
        for (const path of KAMAL_FILES) {
            const text = await repo.text(path).catch(() => undefined);
            if (text) return readKamal(text, { url: access.repository, branch: access.branch }, values);
        }
        throw new PlatformRefusal("configMissing");
    }
    const base = platformAddress(access.address);
    if (!base) throw new PlatformRefusal("address");
    switch (access.kind) {
        case "coolify":
            return readCoolify(base, access.key, values, reach);
        case "dokploy":
            return readDokploy(base, access.key, values, reach);
        case "portainer":
            return readPortainer(base, access.key, values, reach);
        case "caprover":
            return readCaprover(base, { password: access.key, code: access.code }, values, reach);
    }
}
