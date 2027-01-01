/**
 * The container one job of the engine runs in, whichever machine holds it. It
 * starts with nothing of the job's, waits for the driver, the job and its actions
 * to be written into it, and hands over to the driver once the last is there.
 */

import { RUNNER_FENCE_WAIT } from "@polaris/core";

/** The driver's own names (`worker-driver.mjs`), which the bundle must not
 *  pull in. A test holds the two to the same values. */
export const FILES = { driver: ".polaris-driver.mjs", job: ".polaris-job.json", go: ".polaris-go", actions: ".polaris-actions" };

/** The runner release the engine is held to: its protocol is not a public one. */
export const ENGINE_IMAGE = "ghcr.io/actions/actions-runner:2.339.1";

export const ENGINE_HOME = "/home/runner";

/** A cancel takes the worker about 13 seconds, with its `always()` steps. */
export const STOP_GRACE_SECONDS = 45;

/** How much of a container's log is read back. */
export const ENGINE_LOG_CHARS = 512 * 1024;

/** A container nothing is ever delivered to ends by itself. */
const DELIVERY_SECONDS = 600;

export const enginePath = (file: string) => `${ENGINE_HOME}/${file}`;

/** The container's command. */
export function engineBoot(): string {
    return [
        "trap 'exit 143' TERM",
        RUNNER_FENCE_WAIT,
        `timeout ${DELIVERY_SECONDS} sh -c 'while [ ! -f ${enginePath(FILES.go)} ]; do sleep 0.2; done' || exit 1`,
        `exec ${ENGINE_HOME}/externals/node24/bin/node ${enginePath(FILES.driver)} ${ENGINE_HOME}`
    ].join("; ");
}

/** The engine's timestamp off each line, which leaves the line as it was printed. */
export const unstamped = (log: string) => log.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gm, "");
