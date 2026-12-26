/**
 * One action over several automations. Each goes through the call a single row
 * uses, one after another, so it is checked on its own and a refusal leaves the
 * rest done.
 */

import * as service from "./service";
import type { RunActor } from "./types";
import { moveToFolder } from "./organize";
import type * as core from "@polaris/core";

export interface BulkOutcome {
    readonly done: readonly string[];
    readonly failed: readonly { id: string; code: service.AutomationAccessError["code"] | null }[];
}

export async function runBulk(
    actor: RunActor,
    input: core.AutomationBulk,
    copyName: (name: string) => string
): Promise<BulkOutcome> {
    const done: string[] = [];
    const failed: { id: string; code: service.AutomationAccessError["code"] | null }[] = [];
    for (const id of new Set(input.ids)) {
        try {
            if (input.op === "enable") await service.setEnabled(actor, id, true);
            else if (input.op === "disable") await service.setEnabled(actor, id, false);
            else if (input.op === "delete") await service.deleteAutomation(actor, id);
            else if (input.op === "duplicate")
                await service.duplicateAutomation(actor, id, copyName);
            else if ("folderId" in input) await moveToFolder(actor, id, input.folderId);
            done.push(id);
        } catch (caught) {
            if (!(caught instanceof service.AutomationAccessError))
                console.error("polaris: a bulk automation action failed:", caught);
            failed.push({
                id,
                code: caught instanceof service.AutomationAccessError ? caught.code : null
            });
        }
    }
    return { done, failed };
}
