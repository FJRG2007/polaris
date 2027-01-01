"use server";

/** The service's `polaris.yaml`: what the last deploy read and how it would be written now.
 *  The file names the service's commands, so it is read with the right to see its settings. */

import { reply } from "./reply";
import { requirePermission } from "@/lib/session";
import { repoFileView, type RepoFileView } from "@/lib/deploy/repo-config";
import { requireApplicationAccess } from "@/lib/deploy-project-access";

export async function repoFileAction(
    applicationId: string
): Promise<{ error?: string; view?: RepoFileView }> {
    const user = await requirePermission("deploy.read");
    try {
        await requireApplicationAccess(applicationId, user.id, "service.configure");
        return { view: await repoFileView(applicationId) };
    } catch (caught) {
        console.error("polaris: could not read a service's file:", caught);
        return { error: await reply("behaviour.loadFailed") };
    }
}
