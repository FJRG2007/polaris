/**
 * What is known now about GitHub's machines for each repository: the watcher
 * writes it, the lease and the screens read it. Held for the process, on
 * `globalThis` because the background pass and the pages are bundled apart, and
 * stored so a restart in the middle of an outage does not read as recovery.
 */

import { prisma } from "@polaris/db";
import { ACTIONS_LEVELS, HEALTHY, type ActionsHealth, type ActionsLevel } from "@polaris/core";

const shared = globalThis as {
    polarisActionsHealth?: Map<string, ActionsHealth>;
    polarisActionsRestored?: Promise<void> | null;
};
const held = (shared.polarisActionsHealth ??= new Map<string, ActionsHealth>());

export const actionsHealth = (repoKey: string): ActionsHealth => held.get(repoKey) ?? HEALTHY;

const levelOf = (value: string): ActionsLevel => ACTIONS_LEVELS.find((level) => level === value) ?? "ok";

/** Read what was stored, once per process. A failed read is tried again. */
export function restoreActionsHealth(): Promise<void> {
    return (shared.polarisActionsRestored ??= (async () => {
        try {
            for (const row of await prisma.runnerCiState.findMany()) {
                if (held.has(row.repoKey)) continue;
                held.set(row.repoKey, {
                    level: levelOf(row.level),
                    since: row.since?.getTime() ?? 0,
                    against: row.against,
                    toward: levelOf(row.toward)
                });
            }
        } catch (error) {
            shared.polarisActionsRestored = null;
            console.error("polaris: could not restore the state of GitHub's machines:", error);
        }
    })());
}

export async function holdActionsHealth(repoKey: string, health: ActionsHealth): Promise<void> {
    const before = actionsHealth(repoKey);
    held.set(repoKey, health);
    if (before.level === health.level && before.against === health.against && before.toward === health.toward) return;
    const stored = {
        level: health.level,
        since: health.since ? new Date(health.since) : null,
        against: health.against,
        toward: health.toward
    };
    await prisma.runnerCiState.upsert({ where: { repoKey }, create: { repoKey, ...stored }, update: stored });
}
