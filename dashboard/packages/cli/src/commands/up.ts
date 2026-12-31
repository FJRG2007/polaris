/**
 * `plr service up`: build and deploy the folder you are in.
 *
 * Sent with a key of its own, so when the connection drops it is sent again
 * without the service being deployed twice.
 */

import { stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { Flags } from "../args.js";
import { basename, resolve } from "node:path";
import { CliError } from "../errors.js";
import { line, printJson } from "../output.js";
import { deployStartedSchema } from "../schemas.js";
import { fancy, spinning } from "../ui.js";
import { answer, send } from "../api.js";
import { folderFiles, zipFolder } from "../folder.js";
import { requireSession, type Context } from "../context.js";
import { followBuild, refOf, resolveService } from "./deploy.js";

const TRIES = 3;
const PAUSE_MS = 2_000;
const TIMEOUT_MS = 15 * 60_000;

export async function up(
    context: Context,
    flags: Flags,
    ref: string | undefined,
    folder: string | undefined
): Promise<void> {
    const session = await requireSession(context, flags);
    const dir = resolve(folder ?? ".");
    if (!(await stat(dir).catch(() => null))?.isDirectory())
        throw new CliError(`${folder ?? dir} is not a folder.`, 2);
    const ui = await fancy(context, flags);
    ui?.intro("plr service up");
    const found = await resolveService(context, session, ref, ui);
    const picked = !ref && !context.host.env.POLARIS_SERVICE;
    if (ui && picked && !(await ui.confirm(`Deploy ${basename(dir)} to ${refOf(found)}?`, true))) {
        ui.outro("Nothing was deployed.");
        return;
    }
    const { files: listed, secrets } = await folderFiles(dir);
    const { zip, files } = await zipFolder(dir, listed);
    if (secrets.length > 0) {
        const said = `Left out ${secrets.join(", ")}. Set those values with plr env set.`;
        if (ui) ui.info(said);
        else context.io.err(`${said}\n`);
    }
    const raw = {
        body: zip,
        headers: {
            "content-type": "application/zip",
            "x-polaris-name": encodeURIComponent(basename(dir)),
            "idempotency-key": randomUUID()
        }
    };
    const upload = async () => {
        for (let attempt = 1; ; attempt += 1) {
            const last = attempt === TRIES;
            try {
                const response = await send(session.connection, "POST", `/api/v1/deploy/services/${found.id}/source`, {
                    fetch: context.fetch,
                    timeoutMs: TIMEOUT_MS,
                    raw
                });
                if (last || ![502, 503, 504].includes(response.status))
                    return await answer(session.connection, response, deployStartedSchema);
            } catch (caught) {
                // A refusal is an answer; only a request that got none is sent again.
                if (last || !(caught instanceof CliError) || !caught.message.startsWith("Could not reach")) throw caught;
            }
            await context.sleep(PAUSE_MS * attempt);
        }
    };
    const { deploymentId } = ui
        ? await spinning(
              ui,
              {
                  start: `Sending ${files} files to ${refOf(found)}`,
                  done: (started) => `Deployment ${started.deploymentId} started`,
                  failed: "Polaris did not take the folder"
              },
              upload
          )
        : await upload();
    if (flags.json) return printJson(context.io, { deploymentId, files });
    if (!ui) line(context.io, `Deploying ${files} files to ${refOf(found)}: deployment ${deploymentId}.`);
    if (flags.follow) return followBuild(context, session, deploymentId);
    const watch = `Watch it with plr deployment logs ${deploymentId} --follow`;
    if (ui) ui.outro(watch);
    else line(context.io, watch);
}
