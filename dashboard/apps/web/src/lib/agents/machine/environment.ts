/** What an environment asks of the machines that run in it. */

import { z } from "zod";
import { machineDb } from "./db";
import { sizeSchema } from "./size";
import { IDLE_PAUSE_MOST, MOST_HOURS_MOST } from "./settings";

export const environmentMachineSchema = sizeSchema.and(
    z.object({
        idlePauseMinutes: z.number().int().min(0).max(IDLE_PAUSE_MOST).nullable(),
        mostHours: z.number().int().min(0).max(MOST_HOURS_MOST).nullable()
    })
);

export type EnvironmentMachine = z.infer<typeof environmentMachineSchema>;

export async function readEnvironmentMachineRow(environmentId: string): Promise<EnvironmentMachine> {
    const row = await machineDb().agentEnvironmentMachine.findUnique({ where: { environmentId } });
    if (!row) return { size: "", cpus: null, memoryMb: null, idlePauseMinutes: null, mostHours: null };
    return {
        size: row.size as EnvironmentMachine["size"],
        cpus: row.cpus,
        memoryMb: row.memoryMb,
        idlePauseMinutes: row.idlePauseMinutes,
        mostHours: row.mostHours
    };
}

export async function saveEnvironmentMachineRow(environmentId: string, value: EnvironmentMachine): Promise<void> {
    await machineDb().agentEnvironmentMachine.upsert({
        where: { environmentId },
        create: { environmentId, ...value },
        update: value
    });
}
