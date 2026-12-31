/**
 * Deploying a service when a new tag appears, instead of on every push. The
 * webhook and the poller both end here, so one tag is one deploy whichever of
 * them hears of it first.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { deployOrHold } from "./ci-wait";
import { repositoryName } from "../forges/address";
import { sourceRepository, type SourceRepository } from "./source-repository";
import { isNewTag, newestTag, tagMark, trackedTags, type RepoTag } from "./tags";

export interface TaggedApplication {
    readonly id: string;
    readonly autoDeploy: boolean;
    readonly waitForCi: boolean;
    readonly lastDeployedSha: string | null;
    readonly tagPattern: string | null;
    readonly lastTag: string | null;
    readonly environment: { readonly branch: string | null };
}

/** The subject line of a release made from a tag. */
export function taggedMessage(tag: string, message: string | null | undefined): string {
    const subject = message?.split("\n")[0]?.trim();
    return subject && subject !== tag ? `${tag} - ${subject}` : tag;
}

/**
 * Deploy the newest tag a service follows, if it has not been seen. The first
 * look only notes where it stands: turning this on never deploys anything.
 */
export async function deployNewTag(
    app: TaggedApplication,
    ownerId: string,
    repository: SourceRepository,
    tags: readonly RepoTag[] | null
): Promise<boolean> {
    const pattern = trackedTags(app, app.environment);
    if (!pattern || !tags) return false;
    const newest = newestTag(tags, pattern);
    if (app.lastTag === null) {
        await remember(app, newest);
        return false;
    }
    if (!newest || !isNewTag(newest, app.lastTag)) return false;
    const commit = await repository.latestCommit(newest.sha).catch(() => null);
    const started = await deployOrHold(app, ownerId, {
        commitSha: newest.sha,
        commitMessage: taggedMessage(newest.name, commit?.message),
        authorName: commit?.authorName ?? undefined,
        authorAvatarUrl: commit?.authorAvatarUrl ?? undefined,
        repoFullName: repository.name,
        branch: newest.name
    });
    // After the deploy: one that could not start is tried again on the next look.
    await remember(app, newest);
    return started;
}

/** Only over what was read, so a pattern changed meanwhile keeps its own mark. */
async function remember(app: TaggedApplication, tag: RepoTag | null): Promise<void> {
    await prisma.application.updateMany({
        where: { id: app.id, tagPattern: app.tagPattern, lastTag: app.lastTag },
        data: { lastTag: tagMark(tag) }
    });
}

/** A tag was pushed to a repository: look at every service that follows its tags.
 *  Returns how many deployments it started. */
export async function deployTagsOf(repoFullName: string): Promise<number> {
    const apps = await prisma.application.findMany({
        where: {
            autoDeploy: true,
            tagPattern: { not: null },
            sourceType: { in: ["dockerfile", "nixpacks"] }
        },
        include: { environment: { include: { project: true } } }
    });
    const wanted = repoFullName.toLowerCase();
    const reads = new Map<string, Promise<[SourceRepository, RepoTag[] | null] | null>>();
    let started = 0;
    for (const app of apps) {
        const repoUrl = repoUrlOf(app.sourceConfig);
        if (repositoryName(repoUrl) !== wanted) continue;
        // One read for each project owner, since each reads with their own account.
        const ownerId = app.environment.project.ownerId;
        const read = reads.get(ownerId) ?? readTags(ownerId, repoUrl);
        reads.set(ownerId, read);
        try {
            const found = await read;
            if (found && (await deployNewTag(app, ownerId, found[0], found[1]))) started += 1;
        } catch {
            // This service is looked at again by the poller; the others go on.
        }
    }
    return started;
}

async function readTags(
    ownerId: string,
    repoUrl: string
): Promise<[SourceRepository, RepoTag[] | null] | null> {
    const repository = await sourceRepository(ownerId, repoUrl);
    return repository ? [repository, await repository.tags()] : null;
}

function repoUrlOf(sourceConfig: string): string {
    try {
        const source = JSON.parse(sourceConfig) as Record<string, unknown>;
        return typeof source.repoUrl === "string" ? source.repoUrl : "";
    } catch {
        return "";
    }
}

/** What a service that starts following `pattern` has already seen, or null when
 *  its tags cannot be read right now and the next look notes it instead. */
export async function startingMark(
    ownerId: string,
    sourceConfig: string,
    pattern: string
): Promise<string | null> {
    const repoUrl = repoUrlOf(sourceConfig);
    const found = repoUrl ? await readTags(ownerId, repoUrl).catch(() => null) : null;
    return found?.[1] ? tagMark(newestTag(found[1], pattern)) : null;
}
