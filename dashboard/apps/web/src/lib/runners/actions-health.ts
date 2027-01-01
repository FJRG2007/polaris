/**
 * What is known now about GitHub's machines for each repository, held for the
 * process: the watcher writes it, the lease and the screens read it. On
 * `globalThis` because the background pass and the pages are bundled apart.
 */

import { HEALTHY, type ActionsHealth } from "@polaris/core";

const shared = globalThis as { polarisActionsHealth?: Map<string, ActionsHealth> };
const held = (shared.polarisActionsHealth ??= new Map<string, ActionsHealth>());

export const actionsHealth = (repoKey: string): ActionsHealth => held.get(repoKey) ?? HEALTHY;

export function holdActionsHealth(repoKey: string, health: ActionsHealth): void {
    held.set(repoKey, health);
}
