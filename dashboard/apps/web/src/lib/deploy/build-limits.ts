/**
 * The most a service's builds may take from the machine they run on. Kept on its build
 * config and read by every deploy; empty by default, which still leaves the services
 * first in line (see `build-room`).
 */

import { prisma } from "@polaris/db";
import type { BuildLimits } from "@polaris/deploy";
import { resourceLimitsSchema, type ResourceLimitsInput } from "@polaris/core";

const NONE: ResourceLimitsInput = { cpus: null, memoryMb: null };

function parseBuild(raw: string): Record<string, unknown> {
    try {
        const parsed = JSON.parse(raw || "{}") as unknown;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
}

/** The stored limits; one that no longer validates is no limit. */
export function buildLimitsView(build: Record<string, unknown>): ResourceLimitsInput {
    const parsed = resourceLimitsSchema.safeParse(build.limits);
    return parsed.success ? parsed.data : NONE;
}

/** What a deploy of this service holds its build to; nothing when it has no limits. */
export function storedBuildLimits(
    applicationId: string,
    build: Record<string, unknown>
): { limits?: BuildLimits } {
    const { cpus, memoryMb } = buildLimitsView(build);
    if (cpus === null && memoryMb === null) return {};
    return {
        limits: {
            group: applicationId.toLowerCase(),
            ...(cpus === null ? {} : { cpus }),
            ...(memoryMb === null ? {} : { memoryMb })
        }
    };
}

async function owned(applicationId: string, ownerId: string) {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { id: true, buildConfig: true }
    });
    if (!app) throw new Error("Application not found");
    return { id: app.id, build: parseBuild(app.buildConfig) };
}

export async function readBuildLimits(
    applicationId: string,
    ownerId: string
): Promise<ResourceLimitsInput> {
    return buildLimitsView((await owned(applicationId, ownerId)).build);
}

/** Store validated limits; the next build takes them. False when nothing changed. */
export async function setBuildLimits(
    applicationId: string,
    ownerId: string,
    next: ResourceLimitsInput
): Promise<boolean> {
    const { id, build } = await owned(applicationId, ownerId);
    const current = buildLimitsView(build);
    if (current.cpus === next.cpus && current.memoryMb === next.memoryMb) return false;
    build.limits = next.cpus === null && next.memoryMb === null ? undefined : next;
    await prisma.application.update({ where: { id }, data: { buildConfig: JSON.stringify(build) } });
    return true;
}
