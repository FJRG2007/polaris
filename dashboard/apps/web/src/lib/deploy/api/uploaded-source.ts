/** A folder sent as a zip, built and deployed as a service's next release. */

import { DeployApiRefusal } from "./refusal";
import * as deployService from "@/lib/deploy-service";
import { requireScope, resolveService, type DeployCaller } from "./surface";
import { SourceRefusal, storeUploadedSource, type UploadedSource } from "@/lib/deploy/source-upload";

/** The service a folder may be sent to by this caller: it changes what the service
 *  is built from and then deploys it, so it takes both permissions. */
export async function sourceTarget(
    caller: DeployCaller,
    ref: string
): Promise<{ applicationId: string; ownerId: string }> {
    requireScope(caller, "deploy.manage");
    await resolveService(caller, ref, "service.configure");
    const { access, applicationId } = await resolveService(caller, ref, "deploy.run");
    return { applicationId, ownerId: access.ownerId };
}

export async function deployUploadedSource(
    caller: DeployCaller,
    target: { readonly applicationId: string; readonly ownerId: string },
    zip: { readonly file: string; readonly name: string }
): Promise<{ deploymentId: string; upload: UploadedSource }> {
    const { applicationId, ownerId } = target;
    let upload: UploadedSource;
    try {
        upload = await storeUploadedSource(applicationId, ownerId, zip.file, zip.name);
    } catch (caught) {
        if (caught instanceof SourceRefusal) throw new DeployApiRefusal(400, caught.message);
        throw caught;
    }
    try {
        await deployService.ensureApplicationDomain(applicationId, ownerId);
    } catch {
        // No free address to give it yet; it still deploys without one.
    }
    const deploymentId = await deployService.deployApplication(applicationId, ownerId, caller.userId, {
        trigger: "upload",
        audit: { via: caller.via, keyId: caller.keyId, files: upload.files, bytes: upload.bytes }
    });
    return { deploymentId, upload };
}
