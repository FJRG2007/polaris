/**
 * Speakers on the network: found, and, for a Google Cast receiver, read and
 * told its volume, mute, play and pause. Used by Places' LG speaker driver,
 * which speaks LG's own protocol itself and falls back to this.
 *
 * Server-only.
 */

import { isPrivateIp } from "@polaris/core";
import { discoverUnits, hostAddresses, portOpen, sweepTargets } from "./discovery";
import {
    CAST_PORT,
    CastConnection,
    NS_MEDIA,
    NS_RECEIVER,
    PLATFORM_ID,
    parseEurekaInfo,
    parseMediaStatus,
    parseReceiverStatus,
    type CastReceiverStatus
} from "./cast-protocol";

/** LG's local speaker protocol (google/python-temescal). */
const LG_SPEAKER_PORT = 9741;
const KNOCKS_AT_ONCE = 64;

export interface SpeakerFound {
    readonly address: string;
    readonly name: string;
    readonly model: string;
}

/** Every address answering on LG's speaker port, and every LG Cast receiver
 *  that is not a TV. */
export async function speakerFound(): Promise<SpeakerFound[]> {
    const targets = [
        ...new Set((await hostAddresses()).flatMap((net) => sweepTargets(net.address, net.cidr)))
    ].filter((address) => isPrivateIp(address));
    const found = new Set<string>();
    let at = 0;
    const [units] = await Promise.all([
        discoverUnits(),
        ...Array.from({ length: KNOCKS_AT_ONCE }, async () => {
            while (at < targets.length) {
                const address = targets[at++]!;
                if (await portOpen(address, LG_SPEAKER_PORT)) found.add(address);
            }
        })
    ]);
    const known = new Map(units.map((unit) => [unit.address, unit]));
    for (const unit of units) {
        // A soundbar does not always name its maker; its own name often does.
        const lg = /\bLG\b/i.test(`${unit.manufacturer} ${unit.model} ${unit.name}`);
        if (lg && unit.protocols.includes("cast") && !unit.protocols.includes("androidtv")) {
            found.add(unit.address);
        }
    }
    return [...found].map((address) => ({
        address,
        name: known.get(address)?.name || "LG speaker",
        model: known.get(address)?.model ?? ""
    }));
}

async function withCast<T>(
    address: string,
    work: (link: CastConnection, status: CastReceiverStatus) => Promise<T>
): Promise<T | null> {
    if (!isPrivateIp(address) || !(await portOpen(address, CAST_PORT, 2000))) return null;
    const link = new CastConnection(address);
    try {
        await link.open();
        const answer = await link.request(PLATFORM_ID, NS_RECEIVER, { type: "GET_STATUS" }, 4000);
        const status = parseReceiverStatus(answer.payload);
        return status ? await work(link, status) : null;
    } catch {
        return null;
    } finally {
        link.close();
    }
}

/** The media session loaded on the receiver, or null when nothing is. */
async function mediaOf(
    link: CastConnection,
    status: CastReceiverStatus
): Promise<{ transportId: string; mediaSessionId: number } | null> {
    if (!status.app) return null;
    const { transportId } = status.app;
    link.join(transportId);
    const answer = await link
        .request(transportId, NS_MEDIA, { type: "GET_STATUS" }, 3000)
        .catch(() => null);
    const media = answer ? parseMediaStatus(answer.payload) : null;
    return media ? { transportId, mediaSessionId: media.mediaSessionId } : null;
}

export interface CastRead {
    readonly name: string;
    readonly model: string;
    /** 0 to 100. */
    readonly volume: number | null;
    readonly muted: boolean | null;
    readonly playing: boolean;
}

/** What a Cast receiver is at, or null when the address is not one. */
export async function castRead(address: string): Promise<CastRead | null> {
    return withCast(address, async (link, status) => {
        const info = await fetch(
            `http://${address}:8008/setup/eureka_info?params=name,device_info`,
            { signal: AbortSignal.timeout(3000), redirect: "error" }
        )
            .then(async (response) => parseEurekaInfo(await response.text()))
            .catch(() => null);
        return {
            name: info?.name ?? "",
            model: info?.model ?? "",
            volume: status.volume,
            muted: status.muted,
            playing: (await mediaOf(link, status)) !== null
        };
    });
}

export async function castSet(
    address: string,
    change: { volume?: number; muted?: boolean; playback?: "play" | "pause" }
): Promise<void> {
    const done = await withCast(address, async (link, status) => {
        const volume = {
            ...(change.volume === undefined
                ? {}
                : { level: Math.min(1, Math.max(0, change.volume / 100)) }),
            ...(change.muted === undefined ? {} : { muted: change.muted })
        };
        if (Object.keys(volume).length > 0) {
            await link.request(PLATFORM_ID, NS_RECEIVER, { type: "SET_VOLUME", volume });
        }
        if (change.playback) {
            const media = await mediaOf(link, status);
            if (!media) return false;
            await link.request(media.transportId, NS_MEDIA, {
                type: change.playback === "play" ? "PLAY" : "PAUSE",
                mediaSessionId: media.mediaSessionId
            });
        }
        return true;
    });
    if (!done) throw new Error("The speaker did not answer on the network.");
}
