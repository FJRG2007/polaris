/**
 * What plays on a Polaris TV, for whoever may operate the television it runs on.
 *
 * An app knows a television by its address; the Polaris TV on it is the connected
 * TV key that last called from that address. Who may see or control it is the
 * calling app's rule, which is why each TV comes with its owner.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { commandSchema } from "./schema";
import { isPrivateIp } from "@polaris/core";
import { PlayingRegistry, type TvPlaying } from "./registry";

/** Kept on the global object so every route bundle sees the same TVs. */
const shared = globalThis as typeof globalThis & { polarisTvPlaying?: PlayingRegistry };
export const tvPlaying = (shared.polarisTvPlaying ??= new PlayingRegistry());

export interface TvAtAddress {
    readonly keyId: string;
    readonly userId: string;
}

/** The connected TVs that last called from this LAN address, newest first. */
export async function tvsAt(address: string): Promise<TvAtAddress[]> {
    // A public address is shared by a whole household, or a whole carrier.
    if (!isPrivateIp(address)) return [];
    const keys = await prisma.apiKey.findMany({
        where: {
            kind: "tv",
            lastUsedIp: address,
            revokedAt: null,
            enabled: true,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
        },
        orderBy: { lastUsedAt: "desc" },
        take: 5,
        select: { id: true, userId: true }
    });
    return keys.map((key) => ({ keyId: key.id, userId: key.userId }));
}

/** What a TV is playing. The picture is left out when the reader already holds it. */
export async function readPlaying(
    keyId: string,
    heldArtworkId: string | null
): Promise<(TvPlaying & { artwork: string | null }) | null> {
    const playing = tvPlaying.read(keyId);
    if (!playing) return null;
    const { artworkId } = playing;
    const data =
        artworkId && artworkId !== heldArtworkId ? tvPlaying.artwork(keyId, artworkId) : null;
    return { ...playing, artwork: data ? `data:image/jpeg;base64,${data}` : null };
}

export async function sendPlaybackCommand(keyId: string, command: unknown): Promise<boolean> {
    const parsed = commandSchema.safeParse(command);
    return parsed.success && tvPlaying.send(keyId, parsed.data);
}
