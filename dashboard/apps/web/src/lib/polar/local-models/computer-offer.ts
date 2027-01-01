/**
 * The llama.cpp build a person's computer is offered when it loads a model
 * (`local-engine`), from the releases the engine channel checked
 * (`engine-service.ts`): a release a day old or older, every file with the
 * SHA-256 GitHub lists for it. The computer keeps the Automatic / Ask / Keep
 * choice a model server has, under its own id. Server-only.
 */

import * as core from "@polaris/core";
import * as engines from "./engine-service";
import * as releases from "./engine-releases";

/** What one computer can run, of one release: each way whose files are all listed. Pure. */
export function offerOf(
    release: releases.EngineRelease,
    platform: string,
    arch: string,
    gpus: readonly string[]
): core.LlamaOffer | null {
    const variants = core.llamaCandidates(release.build, platform, arch, gpus).flatMap((candidate) => {
        const files = candidate.files.flatMap((name) => {
            const sha256 = release.assets?.[name];
            return sha256 ? [{ name, sha256 }] : [];
        });
        return files.length === candidate.files.length ? [{ device: candidate.device, files }] : [];
    });
    return variants.length > 0
        ? {
              build: release.build,
              slowerThan: releases.SLOWER_THAN,
              variants: variants.slice(0, core.LOCAL_ENGINE_LIMITS.variants)
          }
        : null;
}

/**
 * The build the computer should run now: the newest one it has not undone,
 * unless its owner asked to be asked or to keep the one it has. Null when no
 * release with files is known. Pure.
 */
export function wantedBuild(
    channel: Pick<releases.EngineChannel, "policy" | "build">,
    known: readonly releases.EngineRelease[],
    running: { build?: string; bad: readonly string[] }
): releases.EngineRelease | null {
    const usable = known
        .filter((release) => release.assets && Object.keys(release.assets).length > 0)
        .filter((release) => !running.bad.includes(release.build))
        .sort((a, b) => releases.buildNumber(b.build) - releases.buildNumber(a.build));
    const newest = usable[0] ?? null;
    if (channel.policy === "auto" || !running.build) return newest;
    const kept = channel.build ?? running.build;
    return usable.find((release) => release.build === kept) ?? null;
}

export interface ComputerChannelView {
    readonly policy: releases.EnginePolicy;
    readonly build: string | null;
    /** A newer build waiting for the owner's word, under "ask". */
    readonly offered: string | null;
}

export async function computerChannel(
    runnerId: string,
    running: { build?: string; bad: readonly string[] }
): Promise<ComputerChannelView> {
    const [channel, known] = await Promise.all([
        engines.channelOf(runnerId),
        engines.knownReleases()
    ]);
    const newest = wantedBuild({ policy: "auto", build: null }, known, running)?.build ?? null;
    const offered =
        channel.policy === "ask" &&
        running.build &&
        newest &&
        releases.buildNumber(newest) > releases.buildNumber(channel.build ?? running.build)
            ? newest
            : null;
    return { policy: channel.policy, build: running.build ?? null, offered };
}

/** Change how this computer updates; leaving "automatic" keeps the build it runs. */
export async function setComputerPolicy(
    runnerId: string,
    policy: releases.EnginePolicy,
    running: string | null
): Promise<void> {
    await engines.saveChannel(runnerId, { policy, ...(policy === "auto" ? {} : { build: running }) });
}

/** "Update": the offered build becomes this computer's, from its next load. */
export async function takeComputerUpdate(
    runnerId: string,
    running: { build?: string; bad: readonly string[] }
): Promise<boolean> {
    const { offered } = await computerChannel(runnerId, running);
    if (!offered) return false;
    await engines.saveChannel(runnerId, { build: offered, changedAt: new Date() });
    return true;
}

/** The offer sent with a load. Asks GitHub once when nothing is known yet. */
export async function llamaOfferFor(
    runnerId: string,
    platform: string,
    arch: string,
    gpus: readonly string[],
    running: { build?: string; bad: readonly string[] }
): Promise<core.LlamaOffer | undefined> {
    const channel = await engines.channelOf(runnerId);
    let release = wantedBuild(channel, await engines.knownReleases(), running);
    if (!release) {
        await engines.checkEngineReleases().catch((error) => {
            console.warn("polar: could not check llama.cpp releases", error);
        });
        release = wantedBuild(channel, await engines.knownReleases(), running);
    }
    return release ? (offerOf(release, platform, arch, gpus) ?? undefined) : undefined;
}
