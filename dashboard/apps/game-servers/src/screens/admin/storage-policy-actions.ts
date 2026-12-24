"use server";

/**
 * Where game servers keep their worlds, for everybody on this Polaris: the
 * default for new ones, which NAS locations owners may pick, and whether they
 * pick at all. Stored by core as `storage.gamePolicy`; the NAS locations
 * themselves are added in Management > Storage.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { gameWords } from "../game-words";
import type { AppHostTypes } from "@polaris/app-host";

type StoragePolicy = AppHostTypes["StoragePolicy"];

const policySchema = z.object({
    defaultMode: z.enum(["server", "park", "nas"]),
    defaultConnectionId: z.string().uuid().nullable(),
    ownersChoose: z.boolean(),
    allowedConnectionIds: z.array(z.string().uuid()).max(100).nullable()
});

/** Saved by an instance administrator only, and recorded. */
export async function saveStoragePolicyAction(input: unknown): Promise<{ error?: string }> {
    const user = await host.session.requireUser();
    const t = await gameWords("games");
    if (!user.isAdmin) return { error: t("adminSettings.errors.notAllowed") };
    const parsed = policySchema.safeParse(input);
    if (!parsed.success) return { error: t("adminSettings.storage.invalid") };
    const value = parsed.data;
    if (value.defaultMode !== "server" && !value.defaultConnectionId)
        return { error: t("adminSettings.storage.needsNas") };
    const before = await host.appStorage.readPolicy();
    const defaultConnectionId = value.defaultMode === "server" ? null : value.defaultConnectionId;
    const changedDefault =
        before.defaultMode !== value.defaultMode ||
        before.defaultConnectionId !== defaultConnectionId;
    const next: StoragePolicy = {
        defaultMode: value.defaultMode,
        defaultConnectionId,
        ownersChoose: value.ownersChoose,
        allowedConnectionIds: value.allowedConnectionIds,
        // Game servers created from now on follow a new default; the ones already
        // there stay where they are until somebody chooses.
        since:
            value.defaultMode === "server"
                ? null
                : changedDefault
                  ? new Date().toISOString()
                  : before.since
    };
    await host.appStorage.writePolicy(next);
    await host.auditService.recordAudit({
        actorId: user.id,
        action: "storage.policy.update",
        targetType: "setting",
        targetId: "storage.gamePolicy",
        metadata: { ...next }
    });
    return {};
}
