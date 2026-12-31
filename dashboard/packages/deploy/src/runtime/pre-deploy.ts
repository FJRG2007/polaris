/**
 * The command a service runs before each release takes its place: a database
 * migration, most of the time.
 *
 * It runs once, whatever the copy count, in a container of its own made from the
 * release's image, with the service's variables, files and networks and none of its
 * volumes, ports or names. The release only starts if it ends well, so a migration
 * that fails leaves the version already serving exactly as it was.
 */

import { shortHash } from "../naming.js";
import { parseContainerState } from "./status.js";
import { appComposeSpec, type ComposeSpec } from "../compose-spec.js";
import type { AppDeployPlan, RuntimeContext } from "./driver.js";

const POLL_MS = 1_500;

/** How many answers in a row may be missing before the server counts as gone: a
 *  dropped connection comes back, a canceled deploy never answers again. */
const MISSED_MAX = 10;

/** How long the last lines get to arrive once the command has ended. */
const LAST_LINES_MS = 3_000;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The one container, named after the service rather than the release, so the next
 *  deploy clears away what an interrupted one left. Pure. */
export function preDeploySpec(plan: AppDeployPlan, image: string, network: string): ComposeSpec {
    const base = appComposeSpec(plan, image, network);
    const service = base.services[0];
    if (!service) throw new Error("the release has no container to take its settings from");
    const project = `polaris-before-${shortHash(plan.alias ?? plan.ref.name, 12)}`;
    return {
        project,
        services: [
            {
                name: project,
                image,
                pullPolicy: service.pullPolicy,
                env: service.env,
                ports: [],
                volumes: [],
                ...(service.files ? { files: service.files } : {}),
                labels: {},
                networks: service.networks,
                extraHosts: service.extraHosts,
                cpus: service.cpus,
                memoryMb: service.memoryMb,
                entrypoint: ["/bin/sh", "-c"],
                command: [plan.preDeploy ?? ""],
                restart: "no"
            }
        ],
        volumes: [],
        networks: base.networks
    };
}

/** Run it, when there is one to run. Null when the release may start, else why not. */
export async function runPreDeploy(
    ctx: RuntimeContext,
    plan: AppDeployPlan,
    image: string,
    sleep: (ms: number) => Promise<void> = wait
): Promise<string | null> {
    // A release already served once has had its command run.
    if (!plan.preDeploy || plan.build.rollbackImage || plan.hostNetwork) return null;
    const spec = preDeploySpec(plan, image, ctx.target.proxyNetwork);
    const say = (line: string): void => ctx.log(Buffer.from(`==> ${line}\n`));
    say(`Running before the deploy: ${plan.preDeploy}`);
    const clear = (): Promise<void> => ctx.ports.composeDown(spec.project).catch(() => undefined);
    await clear();
    try {
        try {
            await ctx.ports.composeUp(spec);
        } catch (error) {
            const said = error instanceof Error ? error.message : "";
            return `the command that runs before the deploy could not start${said ? `: ${said}` : ""}`;
        }
        const printed = Promise.resolve(
            ctx.ports.logs(spec.project, (chunk) => ctx.log(chunk), { follow: true })
        ).catch(() => undefined);
        for (let missed = 0; ; ) {
            const state = await Promise.resolve(ctx.ports.inspect(spec.project))
                .then(parseContainerState)
                .catch(() => null);
            if (state?.status === "exited" || state?.status === "dead") {
                await Promise.race([printed, sleep(LAST_LINES_MS)]);
                if (state.exitCode === 0) {
                    say("It finished; starting the new version");
                    return null;
                }
                return `the command that runs before the deploy ended with exit code ${state.exitCode ?? "unknown"}, so the new version was not started`;
            }
            missed = state && state.status !== "unknown" ? 0 : missed + 1;
            if (missed >= MISSED_MAX)
                return "the command that runs before the deploy could not be followed to its end, so the new version was not started";
            await sleep(POLL_MS);
        }
    } finally {
        await clear();
    }
}
