/**
 * Whether a running service has something newer to run.
 *
 * Two questions, one per kind of source. A service built from a repository is
 * behind when its branch has commits the live release does not - `deployFreshness`
 * already answers that. A service run from an image is behind when the tag it was
 * deployed from now points at a different digest in its registry.
 *
 * The digest the live release ran is not recorded by the deploy, so the scan takes
 * it as the tag's digest the first time it sees that release: an image is pulled
 * from the tag at deploy time, so within one pass of a deploy the two agree. What
 * the scan can miss is an image published between a deploy and its first pass,
 * which the next publish corrects. A registry that cannot be read, with the login
 * a deploy would use too, is reported as not checked rather than as current.
 *
 * A service may follow versions instead of one tag (`tagPattern`, such as `17.*`).
 * It is then behind when a later version exists, and is moved to that tag.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { deployFreshness } from "./freshness";
import { askRegistry, tagToMoveTo } from "./image-tags";
import { imageKey, readImageTags, readTagDigest, type RegistryAuth } from "@/lib/registry";

export const updateCheckSchema = z.object({
    deploymentId: z.string(),
    kind: z.enum(["image", "git"]),
    /** The digest the live release was taken to run. */
    baseline: z.string().nullable().default(null),
    /** The digest the tag points at now. */
    latest: z.string().nullable().default(null),
    /** The image reference, as the service names it. */
    image: z.string().nullable().default(null),
    /** The image to move to, for a service that follows versions and is behind. */
    next: z.string().nullable().default(null),
    behindBy: z.number().int().nonnegative().nullable().default(null),
    branch: z.string().nullable().default(null),
    compareUrl: z.string().nullable().default(null),
    /** The digest a deploy was already started for: one that failed is not tried
     *  again until the next version. */
    tried: z.string().nullable().default(null),
    checkedAt: z.string(),
    error: z.string().nullable().default(null)
});
export type UpdateCheck = z.infer<typeof updateCheckSchema>;

/** The stored check, or null when there is none or it no longer reads. */
export function parseUpdateCheck(raw: string | null | undefined): UpdateCheck | null {
    if (!raw) return null;
    try {
        const parsed = updateCheckSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Whether a check says there is something newer to deploy. */
export function hasUpdate(check: UpdateCheck | null): boolean {
    if (!check || check.error) return false;
    if (check.next) return true;
    if (check.kind === "image") return Boolean(check.baseline && check.latest && check.baseline !== check.latest);
    return (check.behindBy ?? 0) > 0;
}

/**
 * An image reference split into what the registry is asked about. Null for one
 * pinned by digest, which cannot move, and for anything that is not a reference.
 */
export function splitImageRef(ref: string): { image: string; tag: string } | null {
    const value = ref.trim();
    if (!value || value.includes("@") || /\s/.test(value)) return null;
    const slash = value.lastIndexOf("/");
    const colon = value.lastIndexOf(":");
    if (colon > slash) return { image: value.slice(0, colon), tag: value.slice(colon + 1) || "latest" };
    return { image: value, tag: "latest" };
}

/** The image a service runs from, when it runs from one. */
export function imageRefOf(app: { sourceType: string; sourceConfig: string }): string | null {
    if (app.sourceType !== "image") return null;
    try {
        const source = JSON.parse(app.sourceConfig) as { imageRef?: unknown };
        return typeof source.imageRef === "string" ? source.imageRef : null;
    } catch {
        return null;
    }
}

/** The next check for one service, from the one before it. Exported for tests. */
export async function checkService(
    app: {
        id: string;
        sourceType: string;
        sourceConfig: string;
        currentDeploymentId: string;
        /** The versions it follows, when it is not just the one tag. */
        follows?: string | null;
    },
    previous: UpdateCheck | null,
    now: Date,
    readDigest: (image: string, tag: string) => Promise<string | null> = readTagDigest,
    readTags: (image: string) => Promise<string[]> = readImageTags
): Promise<UpdateCheck | null> {
    const base = { deploymentId: app.currentDeploymentId, checkedAt: now.toISOString() };
    const ref = imageRefOf(app);
    if (ref) {
        const split = splitImageRef(ref);
        if (!split) return null;
        const prior = previous?.kind === "image" && previous.deploymentId === app.currentDeploymentId ? previous : null;
        try {
            const newer = app.follows
                ? tagToMoveTo(split.tag, await readTags(split.image), app.follows)
                : null;
            if (newer !== null) {
                return updateCheckSchema.parse({
                    ...base,
                    kind: "image",
                    image: ref,
                    baseline: prior?.baseline ?? null,
                    latest: prior?.latest ?? null,
                    tried: prior?.tried ?? null,
                    next: `${split.image}:${newer}`
                });
            }
            const latest = await readDigest(split.image, split.tag);
            return updateCheckSchema.parse({
                ...base,
                kind: "image",
                image: ref,
                // A release seen for the first time is taken to run what its tag is now.
                baseline: prior ? (prior.baseline ?? latest) : latest,
                latest,
                tried: prior?.tried ?? null
            });
        } catch {
            return updateCheckSchema.parse({
                ...base,
                kind: "image",
                image: ref,
                baseline: prior?.baseline ?? null,
                latest: prior?.latest ?? null,
                tried: prior?.tried ?? null,
                // i18n-ignore stored with the scan, written once in the default language
                error: "The registry could not be read, so this was not checked."
            });
        }
    }
    const freshness = await deployFreshness(app.id).catch(() => null);
    if (!freshness) return null;
    return updateCheckSchema.parse({
        ...base,
        kind: "git",
        behindBy: freshness.behindBy,
        branch: freshness.branch,
        compareUrl: freshness.compareUrl
    });
}

/** Deploy the newer image for a service that asked for it. Answers the digest that was
 *  tried, or what it was when nothing was started. */
async function followImage(
    app: {
        id: string;
        updateImage: boolean;
        sourceConfig: string;
        environment: { project: { ownerId: string } };
    },
    check: UpdateCheck,
    readDigest: (image: string, tag: string) => Promise<string | null>
): Promise<string | null> {
    if (app.updateImage && check.next) return moveToVersion(app, check, check.next, readDigest);
    if (!app.updateImage || check.kind !== "image" || !hasUpdate(check) || check.tried === check.latest)
        return check.tried;
    try {
        const { deployApplication } = await import("@/lib/deploy-service");
        await deployApplication(app.id, app.environment.project.ownerId, null, { trigger: "image" });
        return check.latest;
    } catch (error) {
        // Moving to another server, or being copied: the next pass asks again.
        console.warn(`polaris: ${app.id} could not follow its image yet:`, error);
        return check.tried;
    }
}

/**
 * Put a service on a later version of its image and deploy it. The version it is
 * on stays running if the new one does not start; its digest is then remembered as
 * tried, so it is not started again and again.
 */
async function moveToVersion(
    app: { id: string; sourceConfig: string; environment: { project: { ownerId: string } } },
    check: UpdateCheck,
    next: string,
    readDigest: (image: string, tag: string) => Promise<string | null>
): Promise<string | null> {
    const moved = JSON.stringify({
        ...(JSON.parse(app.sourceConfig) as Record<string, unknown>),
        imageRef: next
    });
    // Only over what was read: a change somebody made meanwhile is theirs to keep.
    const set = (from: string, to: string) =>
        prisma.application.updateMany({
            where: { id: app.id, sourceConfig: from },
            data: { sourceConfig: to }
        });
    if ((await set(app.sourceConfig, moved)).count === 0) return check.tried;
    try {
        const { deployApplication } = await import("@/lib/deploy-service");
        await deployApplication(app.id, app.environment.project.ownerId, null, { trigger: "image" });
    } catch (error) {
        console.warn(`polaris: ${app.id} could not move to ${next} yet:`, error);
        await set(moved, app.sourceConfig);
        return check.tried;
    }
    const split = splitImageRef(next);
    return split ? await readDigest(split.image, split.tag).catch(() => check.tried) : check.tried;
}

/**
 * Check every running service, one after another, and store what was found.
 *
 * A registry is asked once per image and tag in a pass, however many services run
 * it: every question counts against what the registry allows this machine, and a
 * deploy is the thing that needs that allowance.
 */
export async function scanServiceUpdates(
    now = new Date(),
    readDigest: (image: string, tag: string, login?: RegistryAuth) => Promise<string | null> = readTagDigest,
    readTags: (image: string, login?: RegistryAuth) => Promise<string[]> = readImageTags
): Promise<{ checked: number; updates: number }> {
    const apps = await prisma.application.findMany({
        where: { currentDeploymentId: { not: null }, desiredState: "running" },
        select: {
            id: true,
            sourceType: true,
            sourceConfig: true,
            currentDeploymentId: true,
            updateCheck: true,
            updateImage: true,
            tagPattern: true,
            environment: { select: { project: { select: { ownerId: true } } } }
        }
    });
    const asked = new Map<string, Promise<unknown>>();
    const once = <T>(key: string, ask: () => Promise<T>): Promise<T> => {
        const answer = (asked.get(key) as Promise<T> | undefined) ?? ask();
        asked.set(key, answer);
        return answer;
    };
    // An answer a login gave is that login's, never another service's.
    const as = (login?: RegistryAuth): string =>
        login ? ` ${JSON.stringify([login.username, login.password])}` : "";
    let checked = 0;
    let updates = 0;
    for (const app of apps) {
        if (!app.currentDeploymentId) continue;
        const reader = { id: app.id, ownerId: app.environment?.project.ownerId ?? "" };
        const readOnce = (image: string, tag: string): Promise<string | null> =>
            askRegistry(reader, image, (login) =>
                once(`${imageKey(image, tag)}${as(login)}`, () => readDigest(image, tag, login))
            );
        const tagsOnce = (image: string): Promise<string[]> =>
            askRegistry(reader, image, (login) =>
                once(`tags ${imageKey(image, "")}${as(login)}`, () => readTags(image, login))
            );
        const next = await checkService(
            {
                ...app,
                currentDeploymentId: app.currentDeploymentId,
                follows: app.updateImage ? app.tagPattern : null
            },
            parseUpdateCheck(app.updateCheck),
            now,
            readOnce,
            tagsOnce
        ).catch(() => null);
        if (!next) continue;
        checked += 1;
        if (hasUpdate(next)) updates += 1;
        next.tried = await followImage(app, next, readOnce);
        await prisma.application.update({ where: { id: app.id }, data: { updateCheck: JSON.stringify(next) } });
    }
    return { checked, updates };
}

/** A service's newer image, as its panel shows it, or null when there is none. */
export async function imageUpdateOf(applicationId: string): Promise<{ image: string; checkedAt: string } | null> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        select: { updateCheck: true, currentDeploymentId: true }
    });
    const check = parseUpdateCheck(app?.updateCheck);
    if (!check || check.kind !== "image" || check.deploymentId !== app?.currentDeploymentId || !hasUpdate(check)) {
        return null;
    }
    return { image: check.next ?? check.image ?? "", checkedAt: check.checkedAt };
}
