/**
 * POST /api/v1/deploy/services/:id/source - a folder, zipped, as the body; builds
 * and deploys it as the service's next release and answers 202 with the deployment
 * id. `X-Polaris-Name` carries the folder's name, URI-encoded.
 *
 * Streamed to disk, and only once the key has been shown to be allowed to.
 */

import { rm } from "node:fs/promises";
import { DeployApiRefusal } from "@/lib/deploy/api/refusal";
import { deployRoute, respond } from "@/lib/deploy/api/http";
import { stageBody, stagedPath, TooLarge } from "@/lib/deploy/staging";
import { folderName, MAX_SOURCE_ZIP } from "@/lib/deploy/source-upload";
import { deployUploadedSource, sourceTarget } from "@/lib/deploy/api/uploaded-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TOO_LARGE = "The zip is larger than 200 MB.";

export const POST = deployRoute("deploy the uploaded folder", true, async ({ caller, request, url, params }) => {
    const declared = Number(request.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_SOURCE_ZIP) throw new DeployApiRefusal(413, TOO_LARGE);
    const target = await sourceTarget(caller, params.id ?? "");
    const file = await stagedPath(".zip");
    try {
        try {
            await stageBody(request.body, file, MAX_SOURCE_ZIP);
        } catch (caught) {
            if (caught instanceof TooLarge) throw new DeployApiRefusal(413, TOO_LARGE);
            throw caught;
        }
        const name = folderName(request.headers.get("x-polaris-name"));
        const { deploymentId, upload } = await deployUploadedSource(caller, target, { file, name });
        const { files, bytes } = upload;
        return respond(url, { deploymentId, files, bytes }, () => `${deploymentId}\n`, 202);
    } finally {
        await rm(file, { force: true });
    }
});
