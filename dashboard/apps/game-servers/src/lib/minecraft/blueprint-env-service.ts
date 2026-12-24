/**
 * Turning command blocks on for a server whose template needs them
 * (`blueprint-env.ts`), from the walk every server already gets.
 *
 * Reaches servers made before their template asked for command blocks. Only the
 * stored variable is written: the server is never restarted for it, and the
 * value reaches the game the next time Polaris starts the container. Recorded
 * once, so an operator who turns command blocks off afterwards keeps them off.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import * as blocks from "./blueprint-env";
import { BLUEPRINT_KEY, MAP_KEY } from "../games-create";

const { listEnvVars, setEnvVars } = host.envVarService;
const { patchInstallConfig, readInstallConfig } = host.appsInstallConfig;

export async function applyCommandBlocks(
    ownerId: string,
    installedAppId: string,
    config: string | null
): Promise<void> {
    const stored = readInstallConfig(config);
    if (stored[blocks.COMMAND_BLOCKS_APPLIED_KEY] === true) return;
    if (!blocks.commandBlocksWanted(stored[BLUEPRINT_KEY], stored[MAP_KEY])) return;
    const install = await prisma.installedApp.findFirst({
        where: { id: installedAppId, ownerId, status: { not: "removed" } },
        select: { id: true, applicationId: true }
    });
    if (!install?.applicationId) return;
    const rows = await listEnvVars("application", install.applicationId, ownerId);
    const current = rows.find((row) => row.key === blocks.COMMAND_BLOCK_VAR)?.value ?? undefined;
    if (blocks.needsCommandBlockWrite(current)) {
        await setEnvVars("application", install.applicationId, ownerId, [
            { key: blocks.COMMAND_BLOCK_VAR, value: "true", isSecret: false }
        ]);
    }
    await patchInstallConfig(install.id, { [blocks.COMMAND_BLOCKS_APPLIED_KEY]: true });
}
