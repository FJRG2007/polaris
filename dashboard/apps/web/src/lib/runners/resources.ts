/** A pool's resource settings, between its columns and the shape the schemas use. */

import { runnerResourcesSchema, type RunnerResources } from "@polaris/core";

interface ResourceColumns {
    readonly priority: string;
    readonly cpuLimit: number | null;
    readonly memoryLimitMb: number | null;
    readonly pauseWhenBusy: boolean;
    readonly busyLoadPercent: number;
    readonly busyFreeMemoryPercent: number;
}

/** A column is not a type: anything unreadable falls back to the cautious
 *  defaults rather than to no limit. */
export function storedResources(row: ResourceColumns): RunnerResources {
    const parsed = runnerResourcesSchema.safeParse({
        priority: row.priority,
        cpus: row.cpuLimit,
        memoryMb: row.memoryLimitMb,
        pauseWhenBusy: row.pauseWhenBusy,
        busyLoadPercent: row.busyLoadPercent,
        freeMemoryPercent: row.busyFreeMemoryPercent
    });
    return parsed.success ? parsed.data : runnerResourcesSchema.parse({});
}

export function resourceColumns(resources: RunnerResources): ResourceColumns {
    return {
        priority: resources.priority,
        cpuLimit: resources.cpus,
        memoryLimitMb: resources.memoryMb,
        pauseWhenBusy: resources.pauseWhenBusy,
        busyLoadPercent: resources.busyLoadPercent,
        busyFreeMemoryPercent: resources.freeMemoryPercent
    };
}
