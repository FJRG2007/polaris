/**
 * Running a built command in a session's container through the host daemon's
 * one-shot exec, whatever its length (`stagedCommands`).
 */

import { randomBytes } from "node:crypto";
import * as commands from "./session-commands";

/**
 * One command through the daemon's exec, however long: a command over the
 * daemon's argument cap is written to the machine in pieces and run from there
 * (`stagedCommands`). The pieces' leftovers are removed when a step fails.
 */
export async function runStaged(
    ports: { runIn(container: string, argv: readonly string[]): Promise<{ code: number; output: string }> },
    containerId: string,
    command: string
): Promise<{ code: number; output: string }> {
    const token = randomBytes(12).toString("hex");
    const steps = commands.stagedCommands(command, token);
    const last = steps.length - 1;
    try {
        for (let index = 0; index < last; index++) {
            const staged = await ports.runIn(containerId, commands.shellArgv(steps[index]!));
            if (staged.code !== 0) throw new Error("The command could not be written to the session's machine.");
        }
    } catch (error) {
        await ports.runIn(containerId, commands.shellArgv(commands.stagedCleanupCommand(token))).catch(() => undefined);
        throw error;
    }
    return ports.runIn(containerId, commands.shellArgv(steps[last]!));
}
