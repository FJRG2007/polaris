/**
 * One round of keeping a device plugin's profiles on the account, run by the
 * page inside the desktop app: read this computer's profiles, read the
 * account's, send what changed here, then hand the app what changed elsewhere
 * with the marks of what the account accepted (`planPluginProfileSync`).
 *
 * A change the account refuses (another computer got there first) is left as
 * it is here and settled on the next round, so a race never loses either side.
 */

import { z } from "zod";
import type { PluginsBridge } from "@/lib/device-plugins-client";
import { accountPluginProfileSchema, planPluginProfileSync, pluginProfileSyncReadSchema, type PluginProfileSyncMarks } from "@polaris/core/device-plugins";

const ROUTE = "/api/account/plugin-profiles";

const listSchema = z.object({ profiles: z.array(accountPluginProfileSchema).max(256) });
const outcomeSchema = z.object({ ok: z.literal(true), revision: z.number().int().min(1) });

export type ProfileSyncOutcome =
    | { readonly ok: true; readonly sent: number; readonly taken: number; readonly copies: number; readonly refused: number }
    | { readonly ok: false; readonly error: "offline" | "app" | "account" };

export async function syncPluginProfiles(bridge: PluginsBridge, plugin: string, fetcher: typeof fetch = fetch): Promise<ProfileSyncOutcome> {
    if (!bridge.profile) return { ok: false, error: "app" };
    let local;
    try {
        local = pluginProfileSyncReadSchema.safeParse(await bridge.profile(plugin, { op: "sync-read" }));
    } catch {
        return { ok: false, error: "app" };
    }
    if (!local.success) return { ok: false, error: "app" };

    let remote;
    try {
        const response = await fetcher(`${ROUTE}?plugin=${encodeURIComponent(plugin)}`, { cache: "no-store", credentials: "same-origin" });
        if (!response.ok) return { ok: false, error: "account" };
        remote = listSchema.safeParse(await response.json());
    } catch {
        return { ok: false, error: "offline" };
    }
    if (!remote.success) return { ok: false, error: "account" };

    const plan = planPluginProfileSync(local.data.profiles, local.data.marks, remote.data.profiles);
    const marks: Record<string, PluginProfileSyncMarks[string]> = { ...plan.marks };
    let refused = 0;
    const sentIds = new Set<string>();
    for (const change of plan.send) {
        try {
            const response = await fetcher(ROUTE, {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ plugin, id: change.id, baseRevision: change.baseRevision, file: change.file })
            });
            const accepted = response.ok ? outcomeSchema.safeParse(await response.json()) : null;
            if (accepted?.success) {
                if (change.hash) marks[change.id] = { revision: accepted.data.revision, hash: change.hash };
                else delete marks[change.id];
                sentIds.add(change.id);
                continue;
            }
        } catch {
            // Settled on the next round.
        }
        refused++;
        // Kept as it was: the next round compares again from the old mark.
        const before = local.data.marks[change.id];
        if (before) marks[change.id] = before;
    }

    // A copy is kept only of a change the account did take this round, so the next one does not copy it again.
    const copies = plan.copies.filter((copy) => sentIds.has(copy.id)).map((copy) => copy.file);
    const same = (a: PluginProfileSyncMarks, b: PluginProfileSyncMarks) => {
        const keys = Object.keys(a);
        return keys.length === Object.keys(b).length && keys.every((key) => a[key]?.revision === b[key]?.revision && a[key]?.hash === b[key]?.hash);
    };
    // Nothing to hand back: the app is left alone, so a round that changes nothing writes nothing.
    if (plan.take.length === 0 && copies.length === 0 && plan.remove.length === 0 && same(marks, local.data.marks)) return { ok: true, sent: plan.send.length - refused, taken: 0, copies: 0, refused };
    try {
        const applied = (await bridge.profile(plugin, { op: "sync-apply", profiles: plan.take, copies, remove: plan.remove, marks })) as { ok?: unknown } | null;
        if (applied?.ok !== true) return { ok: false, error: "app" };
    } catch {
        return { ok: false, error: "app" };
    }
    return { ok: true, sent: plan.send.length - refused, taken: plan.take.length, copies: copies.length, refused };
}
