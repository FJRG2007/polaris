/**
 * The name of the stored key or sign-in a run spends, kept on the run so the
 * list of runs can say which account it ran on.
 *
 * Server-only.
 */

import { compatModelOf } from "@/lib/agents/repo-model";
import { runKeyNameFor } from "@/lib/agents/model-keys";
import { providerForModel } from "@/lib/agents/agent-providers";

/** Null when the model's provider has no stored key, or it could not be read:
 *  a label is never a reason not to start. */
export async function runAccountName(ownerId: string, model: string): Promise<string | null> {
    try {
        const provider = compatModelOf(model)?.split("/")[0] ?? providerForModel(model)?.slug;
        return provider ? await runKeyNameFor(ownerId, provider) : null;
    } catch {
        return null;
    }
}
