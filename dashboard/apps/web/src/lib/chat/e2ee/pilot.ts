/**
 * The sealed-chat pilot (docs/chat-e2ee-mls.md, "Pilot"): an instance admin
 * tests end-to-end encrypted chat in the conversations they choose before the
 * release turns it on for everyone. What is stored is two settings
 * (`flag.ts`); what the rest of sealed chat does with them is `sealingAllowed`.
 *
 * Choosing a chat never touches another one. Taking a chat out is refused once
 * it is sealed - its group or the migration's cut exists - since its sealed
 * messages have no plain copy to go back to; its migrated past can still be
 * rolled back for the 30 days the plain copy is kept (`rollBackConversation`).
 * Switching the pilot off with anything sealed holds it (the kill switch)
 * rather than turning it off, so nothing sealed ever stops opening.
 */

import { prisma } from "@polaris/db";
import { ROLLBACK_DAYS, backupReady } from "./legacy-migration";
import { sealedAlready } from "./sealed-conversation";
import { channelEncryptionMode } from "./encryption-policy";
import { getSetting, setSetting, swapSetting } from "@/lib/setting-store";
import {
    CHAT_E2EE_PILOT_MAX,
    CHAT_E2EE_PILOT_SETTING,
    CHAT_E2EE_ROLLOUT_SETTING,
    chatE2eeRollout,
    forgetChatE2eeRollout,
    pilotChannelsFrom,
    type ChatE2eeState
} from "./flag";

/** Who may run the pilot: an instance admin. The screens ask this same check. */
export function mayRunSealedPilot(user: { readonly isAdmin?: boolean | null }): boolean {
    return user.isAdmin === true;
}

export type PilotRefusal = "notPilot" | "notFound" | "openChannel" | "full" | "sealedAlready" | "envSet";

export class SealedPilotRefusal extends Error {
    constructor(readonly reason: PilotRefusal) {
        super(`sealed chat pilot: ${reason}`);
        this.name = "SealedPilotRefusal";
    }
}

/** Whether anything on this instance is sealed: a group, or a conversation the migration cut. */
async function anythingSealed(): Promise<boolean> {
    const [groups, cuts] = await Promise.all([prisma.mlsGroup.count({ take: 1 }), prisma.chatMigration.count({ where: { state: "cut" }, take: 1 })]);
    return groups + cuts > 0;
}

/**
 * What the admin choice is: `off` or `pilot`. Off with something sealed stores
 * `held`, so every chat already sealed keeps opening and sending. The
 * environment flag outranks it either way, and while it is set the choice is
 * refused rather than stored for nothing.
 */
export async function setSealedPilot(mode: "off" | "pilot"): Promise<ChatE2eeState> {
    const env = process.env.POLARIS_INTERNAL_CHAT_E2EE?.trim();
    if (env === "1" || env === "0") throw new SealedPilotRefusal("envSet");
    const stored = mode === "pilot" ? "pilot" : (await anythingSealed()) ? "held" : null;
    await setSetting(CHAT_E2EE_ROLLOUT_SETTING, stored);
    forgetChatE2eeRollout();
    return (await chatE2eeRollout()).state;
}

/** Change the stored list with a compare-and-swap, so two admins at once lose nothing. */
async function changeList(change: (ids: string[]) => string[]): Promise<string[]> {
    for (let attempt = 0; attempt < 5; attempt++) {
        const before = await getSetting(CHAT_E2EE_PILOT_SETTING);
        const next = change([...pilotChannelsFrom(before)]);
        const value = JSON.stringify(next);
        if (value === (before ?? "[]")) return next;
        if (await swapSetting(CHAT_E2EE_PILOT_SETTING, before, value)) {
            forgetChatE2eeRollout();
            return next;
        }
    }
    throw new Error("the pilot list kept changing");
}

/** Put a conversation under test. Doing it twice is the same as once. */
export async function addPilotChat(channelId: string): Promise<void> {
    if ((await chatE2eeRollout()).state !== "pilot") throw new SealedPilotRefusal("notPilot");
    const channel = await prisma.chatChannel.findUnique({ where: { id: channelId }, select: { id: true } });
    if (!channel) throw new SealedPilotRefusal("notFound");
    // A public channel is not end-to-end encrypted at all (`encryption-policy.ts`).
    if ((await channelEncryptionMode(channelId)) === "open") throw new SealedPilotRefusal("openChannel");
    await changeList((ids) => {
        if (ids.includes(channelId)) return ids;
        if (ids.length >= CHAT_E2EE_PILOT_MAX) throw new SealedPilotRefusal("full");
        return [...ids, channelId];
    });
}

/** Take a conversation out of the test, only while nothing in it is sealed yet. */
export async function removePilotChat(channelId: string): Promise<void> {
    if (await sealedAlready(channelId)) throw new SealedPilotRefusal("sealedAlready");
    await changeList((ids) => ids.filter((id) => id !== channelId));
}

export type PilotChat = {
    readonly channelId: string;
    /** The channel's and its space's name; null for a direct or group message, whose people are not the admin's to see. */
    readonly name: string | null;
    readonly space: string | null;
    /** Whether it is sealed already (its group or the migration's cut exists). */
    readonly sealed: boolean;
    /** The history migration's state, or null before its first pass. */
    readonly migration: "pending" | "converting" | "cut" | "failed" | "rolledBack" | null;
    readonly cutAt: string | null;
    /** Whether the migrated past can still be put back as it was. */
    readonly canRollBack: boolean;
};

function rollbackOpen(cutAt: Date | null, now: Date): boolean {
    return Boolean(cutAt && cutAt.getTime() >= now.getTime() - ROLLBACK_DAYS * 24 * 60 * 60 * 1000);
}

/** The chats under test, in the order they were chosen, in four queries for the lot. */
export async function pilotChats(now = new Date()): Promise<PilotChat[]> {
    // Read as stored rather than from the rollout, so a pilot switched off and held still lists its chats.
    const ids = [...pilotChannelsFrom(await getSetting(CHAT_E2EE_PILOT_SETTING))];
    if (!ids.length) return [];
    const [channels, groups, migrations] = await Promise.all([
        prisma.chatChannel.findMany({
            where: { id: { in: ids } },
            select: { id: true, name: true, dmKey: true, space: { select: { name: true } } }
        }),
        prisma.mlsGroup.findMany({ where: { channelId: { in: ids } }, select: { channelId: true } }),
        prisma.chatMigration.findMany({ where: { channelId: { in: ids } }, select: { channelId: true, state: true, cutAt: true } })
    ]);
    const byId = new Map(channels.map((row) => [row.id, row]));
    const grouped = new Set(groups.map((row) => row.channelId));
    const migrated = new Map(migrations.map((row) => [row.channelId, row]));
    return ids.flatMap((channelId) => {
        const channel = byId.get(channelId);
        // A conversation deleted since it was chosen has nothing left to show.
        if (!channel) return [];
        const direct = channel.dmKey !== null || !channel.space;
        const migration = migrated.get(channelId) ?? null;
        return [
            {
                channelId,
                name: direct ? null : channel.name,
                space: direct ? null : (channel.space?.name ?? null),
                sealed: grouped.has(channelId) || migration?.state === "cut",
                migration: (migration?.state as PilotChat["migration"]) ?? null,
                cutAt: migration?.cutAt?.toISOString() ?? null,
                canRollBack: migration?.state === "cut" && rollbackOpen(migration.cutAt, now)
            }
        ];
    });
}

export type PilotConversationView = {
    readonly state: ChatE2eeState;
    readonly chosen: boolean;
    readonly sealed: boolean;
    readonly full: boolean;
};

/** What a conversation's details show an admin about the pilot. */
export async function pilotConversation(channelId: string): Promise<PilotConversationView> {
    const rollout = await chatE2eeRollout();
    return {
        state: rollout.state,
        chosen: rollout.pilot.has(channelId),
        sealed: await sealedAlready(channelId),
        full: rollout.pilot.size >= CHAT_E2EE_PILOT_MAX
    };
}

export type PilotOverview = {
    readonly state: ChatE2eeState;
    /** The internal environment flag is set, so the screen's choice does nothing and is not offered. */
    readonly envSet: boolean;
    readonly chats: PilotChat[];
    /** No backup of Polaris's database from the last day: a chosen chat's history is not migrated until there is one. */
    readonly waitingOnBackup: boolean;
};

/** What Chat's settings (Polaris apps > Chat > Settings) show of the rollout. */
export async function pilotOverview(): Promise<PilotOverview> {
    const env = process.env.POLARIS_INTERNAL_CHAT_E2EE?.trim();
    const [rollout, chats, ready] = await Promise.all([chatE2eeRollout(), pilotChats(), backupReady()]);
    return { state: rollout.state, envSet: env === "1" || env === "0", chats, waitingOnBackup: !ready };
}
