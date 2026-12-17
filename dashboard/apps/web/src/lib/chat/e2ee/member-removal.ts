/**
 * Rotating a sealed group's keys when its owner takes somebody out of it
 * (docs/chat-e2ee-mls.md, "Removing a member").
 *
 * The server only forgets the membership. The keys move on from the owner's own
 * device, which commits a removal of every leaf the person held: the group goes to
 * a new epoch whose keys they never get, so what is said next stays unreadable to
 * them. Best effort and quiet - a device that is not in the group, or one that
 * cannot reach the server, leaves it to the next member's send, which finds the
 * same leaves through the roster and removes them (`MlsDevice.reconcile`).
 */

import { z } from "zod";

/** What the owner's device does. Injected by tests; the app uses `sealedChat`. */
export interface RemovalDevice {
    /** Whether new sends in the conversation are sealed. */
    sealed(channelId: string): Promise<boolean>;
    /** Remove the accounts' leaves; the addresses removed (none when this device holds no group). */
    removeAccounts(channelId: string, userIds: readonly string[]): Promise<readonly string[]>;
}

const request = z.object({
    channelId: z.string().uuid(),
    userIds: z.array(z.string().uuid()).min(1).max(100)
});

/**
 * What came of it: `rotated` (the group moved to a new epoch without them),
 * `later` (a sealed group this device could not move itself - the next send will),
 * `skipped` (not a sealed conversation, nothing to rotate).
 */
export type Rotation = "rotated" | "later" | "skipped";

export async function rotateAfterRemoval(
    channelId: string,
    userIds: readonly string[],
    device: RemovalDevice = appDevice()
): Promise<Rotation> {
    const parsed = request.safeParse({ channelId, userIds: [...new Set(userIds)] });
    if (!parsed.success) return "skipped";
    try {
        if (!(await device.sealed(parsed.data.channelId))) return "skipped";
        const removed = await device.removeAccounts(parsed.data.channelId, parsed.data.userIds);
        return removed.length ? "rotated" : "later";
    } catch (caught) {
        console.warn(
            "polaris: the keys of a sealed group could not be rotated after a removal; the next send will:",
            caught
        );
        return "later";
    }
}

/** Whether taking somebody out of this group is a removal the server accepts: only a sealed one. */
export async function groupRemovable(channelId: string): Promise<boolean> {
    try {
        return await (await import("./sealed-chat")).conversationSealedHere(channelId);
    } catch {
        return false;
    }
}

function appDevice(): RemovalDevice {
    return {
        sealed: async (channelId) => {
            const chat = await import("./sealed-chat");
            return chat.sealedChatActive() && (await chat.sealsSendsIn(channelId));
        },
        removeAccounts: async (channelId, userIds) =>
            (await import("./sealed-chat")).removeSealedAccounts(channelId, userIds)
    };
}

/**
 * A removal the server accepted, followed by the key rotation of a sealed group;
 * a refusal is handed back untouched and rotates nothing. The rotation is not
 * waited on: the person is out of the list at once.
 */
export async function thenRotate<T extends { error?: string } | null | undefined>(
    removal: Promise<T>,
    channelId: string,
    userIds: readonly string[],
    device?: RemovalDevice
): Promise<T> {
    const result = await removal;
    if (result && !result.error) void rotateAfterRemoval(channelId, userIds, device);
    return result;
}
