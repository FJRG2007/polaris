/**
 * Command blocks for servers made from a template that needs them.
 *
 * The server image starts with command blocks off. A map or blueprint whose
 * world is driven by command blocks sets ENABLE_COMMAND_BLOCK when the server
 * is created, but a server created before its template said so has them off,
 * and the world sits there doing nothing: no countdown, no teleport, no
 * scoreboard. The walk every server gets turns them on for those, once.
 *
 * Pure: which servers want it. Writing the variable is the service
 * (`blueprint-env-service.ts`).
 */

import { findMap } from "./maps";
import { findBlueprint } from "./blueprints";

/** The variable the image reads into `enable-command-block`. */
export const COMMAND_BLOCK_VAR = "ENABLE_COMMAND_BLOCK";

/** Install config key set once the variable has been handed over. */
export const COMMAND_BLOCKS_APPLIED_KEY = "commandBlocksApplied";

/** Whether the blueprint or map the server was made from runs on command blocks. */
export function commandBlocksWanted(blueprintId: unknown, mapId: unknown): boolean {
    const blueprint = typeof blueprintId === "string" ? findBlueprint(blueprintId) : undefined;
    const map = typeof mapId === "string" ? findMap(mapId) : undefined;
    return blueprint?.env?.[COMMAND_BLOCK_VAR] === "true" || map?.env?.[COMMAND_BLOCK_VAR] === "true";
}

/** Whether the stored value leaves command blocks off. */
export function needsCommandBlockWrite(current: string | undefined): boolean {
    return current?.trim().toLowerCase() !== "true";
}
