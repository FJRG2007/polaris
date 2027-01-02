/**
 * The plain-Docker (compose) runtime. It drives a deploy through the RuntimePorts
 * seam, so the same code path runs on the local host (ports backed by the host
 * daemon) and on a remote server (ports backed by SSH). Scaling is delegated to
 * Traefik load-balancing across replicas; a rolling, health-gated replace is a
 * refinement tracked on top of this straight up/down flow.
 */

import type { OutputSink } from "../ports.js";
import { parseContainerState } from "./status.js";
import { imageTag as toImageTag } from "../naming.js";
import { dockerfileBuildOptions } from "../builders/index.js";
import type { ComposeSpec } from "../compose-spec.js";
import { mountFailureReason } from "../mount-failure.js";
import { runPreDeploy } from "./pre-deploy.js";
import { refuseRootImage } from "./root-image.js";
import { RELEASE_IMAGE_GONE, askBeforeServe, pinRelease, rollbackImageOf } from "./release.js";
import { tailIntoLog, waitUntilAnswering, waitUntilListening, waitUntilServing } from "./readiness.js";
import { buildPorts, fetchPorts, holdImages, loadPrebuilt, shipRelease } from "./ship.js";
import {
    deployFailureReason,
    isFetchCutShort,
    isOutOfSpace,
    isStaleImageLease
} from "../deploy-failure.js";
import { FORWARDER_IMAGE, withPortForwarders } from "../private-names.js";
import { appComposeSpec, dbComposeSpec, dbPlanImages, expandReplicas } from "../compose-spec.js";
import type {
    AppDeployPlan,
    DbDeployPlan,
    DeployResult,
    RuntimeContext,
    RuntimeDriver,
    RuntimeStatus,
    ServiceRef
} from "./driver.js";

/**
 * Announce a step and time it. `step("Doing the thing")` writes the line, and
 * the returned function closes it with how long it took (plus an optional word
 * on what happened), so every phase of a deploy accounts for its own seconds.
 */
function timer(ctx: RuntimeContext): (label: string) => (note?: string) => void {
    return (label) => {
        const startedAt = Date.now();
        ctx.log(Buffer.from(`==> ${label}...\n`));
        return (note) => {
            const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
            ctx.log(Buffer.from(`==> ${label}: ${note ? `${note}, ` : ""}${seconds}s\n`));
        };
    };
}

/**
 * Give up, and say why in the log.
 *
 * Every way this pipeline can fail used to end the same way: the reason was
 * returned, the deployment was marked failed, and the log simply stopped -
 * usually mid-step, because a step that throws never writes its closing line.
 * What the operator was left with was a build that looked like it worked and a
 * red badge with nothing to read, which sends them to the wrong place entirely.
 *
 * The reason belongs in the log because the log is what they already have open.
 * It is still returned as well: that is what the deployment record stores.
 */
function fail(ctx: RuntimeContext, error: string): DeployResult {
    ctx.log(
        Buffer.from(`==> Failed: ${error}
`)
    );
    return { ok: false, error };
}

/** The sentence inside an unknown thrown value, or a stated fallback. */
function reasonOf(error: unknown, fallback: string): string {
    return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Bring the containers up, and do it twice when the image store lost the image.
 *
 * Seen in the wild: the pull finishes ("Downloaded newer image for ...:latest"),
 * the very next step asks for the same image, and the daemon answers "unable to
 * lease content: lease does not exist". The content was fetched and the claim on
 * it is gone - typically because something reclaimed disk while the pull was in
 * flight - so the deploy stops on a sentence about leases with an image that had
 * just arrived.
 *
 * Nothing about the app, the registry or the target is wrong, and the operator's
 * only move would be to press deploy again. So it is pressed here: the image is
 * fetched once more and the same spec goes up. Only for this one failure, only
 * once, and only when there is an image to re-fetch - a locally built one has
 * nowhere to be fetched from, and repeating anything else would just fail twice.
 *
 * `refetch` is how the image is got back, not only which one: a pulled image
 * that was pinned as a release runs under a name no registry has, so getting it
 * back is the pull of what it was pinned from and the pin again.
 */
async function composeUpRetryingLease(
    ctx: RuntimeContext,
    spec: ComposeSpec,
    sink: OutputSink,
    refetch: { readonly image: string; readonly again: () => Promise<void> } | null
): Promise<void> {
    try {
        await ctx.ports.composeUp(spec, sink);
    } catch (error) {
        const said = reasonOf(error, "");
        if (!refetch || !isStaleImageLease(said)) throw error;
        ctx.log(
            Buffer.from(
                `The image store lost the image it had just fetched; fetching ${refetch.image} again and starting once more.\n`
            )
        );
        await refetch.again();
        await ctx.ports.composeUp(spec, sink);
    }
}

/**
 * Whether the port-80 forwarder's image is on the machine, fetched if it is not.
 * A convenience must never cost a deploy: a machine that cannot fetch it - no
 * way out to the registry, a pull limit - deploys the service without one, and
 * its log says so; the name and `:<port>` reach it all the same.
 */
async function forwarderReady(ctx: RuntimeContext, sink: OutputSink): Promise<boolean> {
    try {
        await ctx.ports.inspectImage(FORWARDER_IMAGE);
        return true;
    } catch {
        // Not here yet.
    }
    try {
        await ctx.ports.pull(FORWARDER_IMAGE, sink);
        return true;
    } catch (error) {
        ctx.log(
            Buffer.from(
                `==> The port-80 forwarder could not be fetched (${reasonOf(error, "pull failed")}); the service is reached on its own port only
`
            )
        );
        return false;
    }
}

/**
 * Pull, and if the machine had no room for it, make some and pull once more.
 *
 * The one moment where handing back build cache is unambiguously right whatever
 * the disk says: something has already failed, and every byte of cache on that
 * machine is worth less than the deploy that cannot land. What is freed comes
 * back on the next build or pull; volumes are never in it.
 *
 * Only once, and only when the machine actually gave something back. A retry
 * that frees nothing would fail identically, and a loop that keeps pulling at a
 * disk with no room is a deploy that never ends and a log nobody can read.
 */
/** Above this, a pull is started by making room rather than by hoping. Lower
 *  than the housekeeping sweep's own mark, because this is the moment a machine
 *  is about to be asked for several gigabytes it may not have. */
const TIGHT = 0.8;

/**
 * Hand back what the deploy that just finished stopped needing.
 *
 * After every one, whatever the disk says. A release replaces an image, and the
 * one it replaced is unreferenced from that moment - waiting for a threshold
 * means carrying every superseded image until the machine is nearly full, which
 * is the state a pull cannot be recovered from. Cleaning at the end costs a few
 * seconds on a deploy that has already succeeded and is the only moment nothing
 * is waiting on it.
 *
 * Never fails a deploy. It has already worked; a prune that could not run is a
 * disk to sweep later, not a release to undo.
 */
async function tidyAfter(ctx: RuntimeContext): Promise<void> {
    if (!ctx.ports.reclaimSpace) return;
    // Skipped while another deploy is fetching on this machine: its own tidy
    // runs when it finishes, and a prune now would take its half-unpacked layers.
    const freed = await ctx.ports.reclaimSpace({ whenIdle: true }).catch(() => 0);
    if (freed > 0) {
        ctx.log(
            Buffer.from(
                `Handed back ${Math.round(freed / 1_000_000)} MB the old image was holding - no volume was touched.\n`
            )
        );
    }
}

async function pullWithRoom(image: string, ctx: RuntimeContext, sink: OutputSink): Promise<void> {
    // Before the first attempt, not only after a failure. A pull that runs out
    // of room part-way leaves what it had already fetched behind, and nothing in
    // a prune takes that back - so failing first and cleaning afterwards is a
    // machine that gets worse every time somebody tries.
    if (ctx.ports.diskFullness && ctx.ports.reclaimSpace) {
        const fullness = await ctx.ports.diskFullness().catch(() => null);
        if (fullness !== null && fullness >= TIGHT) {
            const freed = await ctx.ports.reclaimSpace({ whenIdle: true }).catch(() => 0);
            if (freed > 0) {
                ctx.log(
                    Buffer.from(
                        `That machine was ${Math.round(fullness * 100)}% full, so ${Math.round(freed / 1_000_000)} MB of build cache and unused layers went first - no volume was touched.\n`
                    )
                );
            }
        }
    }

    try {
        await ctx.ports.pull(image, sink);
        return;
    } catch (error) {
        const said = reasonOf(error, "");
        // Its download was removed part-way by a cleanup that ran over it. The
        // image is fine; fetching it again is the whole fix, and only once.
        if (isFetchCutShort(said)) {
            ctx.log(
                Buffer.from(
                    "Part of that image was removed while it was coming down; fetching it again.\n"
                )
            );
            await ctx.ports.pull(image, sink);
            return;
        }
        if (!isOutOfSpace(said) || !ctx.ports.reclaimSpace) throw error;

        const freed = await ctx.ports.reclaimSpace().catch(() => 0);
        if (freed <= 0) throw error;
        ctx.log(
            Buffer.from(
                `The machine had no room for that image. Freed ${Math.round(freed / 1_000_000)} MB of build cache and unused layers - no volume was touched - and fetching it again.\n`
            )
        );
        await ctx.ports.pull(image, sink);
    }
}

export class ComposeRuntime implements RuntimeDriver {
    public readonly engine = "compose" as const;

    // Compose attaches services to the shared proxy network as an external
    // network; it is created once when the target is set up (onboarding / the
    // dashboard stack), so there is nothing to do here per deploy.
    public async ensureNetwork(): Promise<void> {
        return undefined;
    }

    public async deployApplication(
        plan: AppDeployPlan,
        ctx: RuntimeContext
    ): Promise<DeployResult> {
        // The pipeline's own steps are timed and announced. Without this the log is
        // whatever docker happened to print, so a deploy that spends a minute
        // fetching the source and a second building it reads as a slow build - and
        // a step with no output of its own (mounting a share) looks like a hang.
        const step = timer(ctx);
        // Held from the fetch until the containers are up: a freshly built or
        // pulled image carries no release label until it is pinned, and nothing
        // runs it until compose starts it, so a prune in between takes it.
        const up = await holdImages(fetchPorts(plan, ctx), () => this.bringUp(plan, ctx, step));
        if (!("spec" in up)) return up;
        const { imageTag, effectivePlan, spec } = up;
        // Not a success until it is serving: a container that exists and then
        // exits, crash-loops or reports itself unhealthy must not be promoted.
        // Every copy, one after another: a replica that cannot start is the same
        // release failing, only less often.
        const waited = step("Waiting for it to come up");
        for (const service of spec.services) {
            const ready = await waitUntilServing(ctx, service.name, plan);
            if (!ready.ok) {
                waited("it did not");
                await tailIntoLog(ctx, service.name);
                return fail(ctx, ready.reason);
            }
        }
        // Running is not serving: the edge is only moved onto a release that
        // accepts connections on the port it will be dialed on, so a version that
        // is still booting - or bound to localhost - never answers a visitor.
        const port = effectivePlan.awaitPort ? effectivePlan.expose?.container : undefined;
        let unchecked = false;
        if (port !== undefined) {
            for (const service of spec.services) {
                const listening = await waitUntilListening(ctx, service.name, port, undefined, plan.awaitMs);
                if (!listening.ok) {
                    waited("it did not");
                    await tailIntoLog(ctx, service.name);
                    return fail(ctx, listening.reason);
                }
                if ("unchecked" in listening) unchecked = true;
            }
        }
        // And listening is not ready: where the service says which path tells, that
        // path answers before visitors are sent to it.
        if (port !== undefined && plan.awaitPath) {
            for (const service of spec.services) {
                const ready = await waitUntilAnswering(
                    ctx,
                    service.name,
                    port,
                    plan.awaitPath,
                    undefined,
                    plan.awaitMs
                );
                if (!ready.ok) {
                    waited("it did not");
                    await tailIntoLog(ctx, service.name);
                    return fail(ctx, ready.reason);
                }
                if ("unchecked" in ready)
                    ctx.log(
                        Buffer.from(`${plan.awaitPath.path} could not be asked from here, so it was not checked.\n`)
                    );
            }
        }
        waited(
            port === undefined
                ? undefined
                : unchecked
                  ? `its image has no way to show its sockets, so port ${port} was not checked`
                  : `listening on port ${port}`
        );
        // The release landed, so whatever it replaced is unreferenced from this
        // moment. Handed back now rather than at a threshold: waiting means
        // carrying every superseded image until the machine is nearly full,
        // which is the state a pull cannot be recovered from.
        await tidyAfter(ctx);
        const guessed = plan.expose?.container;
        const detected = effectivePlan.expose?.container;
        return {
            ok: true,
            imageTag,
            ...(guessed !== undefined && detected !== undefined && guessed !== detected
                ? { detectedPort: { from: guessed, to: detected } }
                : {})
        };
    }

    /** Fetch or build the release, pin it, and start its containers. */
    private async bringUp(
        plan: AppDeployPlan,
        ctx: RuntimeContext,
        step: (label: string) => (note?: string) => void
    ): Promise<
        DeployResult | { imageTag: string; effectivePlan: AppDeployPlan; spec: ComposeSpec }
    > {
        const sink = (chunk: Buffer): void => ctx.log(chunk);
        let imageTag: string;
        let kept: string | null;
        try {
            // A service on the host's network always runs the registry's image: a
            // kept release is a retag of it, which the daemon cannot vouch for.
            kept = plan.hostNetwork
                ? null
                : ((await loadPrebuilt(plan, ctx)) ?? (await rollbackImageOf(plan, ctx)));
        } catch (error) {
            return fail(ctx, reasonOf(error, RELEASE_IMAGE_GONE));
        }
        if (kept) {
            imageTag = kept;
        } else if (plan.build.method === "image") {
            if (!plan.build.imageRef) return fail(ctx, "an image source needs an image reference");
            imageTag = plan.build.imageRef;
            const done = step(`Pulling ${plan.build.imageRef}`);
            try {
                await pullWithRoom(imageTag, ctx, sink);
            } catch (error) {
                // Translated on the way out, for the reason deploy-failure.ts
                // gives: the image store reports a disk with no room left as a
                // failed rename inside its own content directory, which reads
                // like a corrupt image and sends people to the registry.
                return fail(
                    ctx,
                    deployFailureReason(
                        reasonOf(error, ""),
                        `could not pull ${plan.build.imageRef}`
                    )
                );
            }
            done();
        } else if (
            (plan.build.method === "dockerfile" || plan.build.method === "nixpacks") &&
            ctx.buildContext
        ) {
            // Build from the cloned repo: a Dockerfile, or Nixpacks auto-detecting the
            // framework (no Dockerfile needed). Then run the built image.
            imageTag = toImageTag(plan.build.name, plan.build.commitSha);
            const fetched = step("Fetching the source");
            const context = await ctx.buildContext();
            fetched();
            const built = step(
                ctx.builder ? `Building the image on ${ctx.builder.name}` : "Building the image"
            );
            try {
                await buildPorts(ctx).build(
                    {
                        tag: imageTag,
                        // A Dockerfile Polaris generated wins: it exists precisely
                        // because the project was recognized, and it pins the runtime
                        // the project asked for rather than whatever the build machine
                        // happens to carry.
                        dockerfile: context.dockerfile ?? plan.build.dockerfilePath,
                        contextTar: context.tar,
                        // Detection may have moved the build up to the repository root -
                        // a workspace cannot install from inside one of its members.
                        root: context.root ?? plan.build.rootDirectory,
                        builder:
                            context.dockerfile || plan.build.method !== "nixpacks"
                                ? "docker"
                                : "nixpacks",
                        ...(plan.build.noCache ? { noCache: true } : {}),
                        ...(plan.build.limits ? { limits: plan.build.limits } : {}),
                        ...dockerfileBuildOptions(
                            plan.build,
                            context.dockerfile || plan.build.method !== "nixpacks" ? "docker" : "nixpacks",
                            Boolean(context.dockerfile)
                        )
                    },
                    sink
                );
            } catch (error) {
                // A build fills the same disk a pull does, and reports it the
                // same unhelpful way.
                return fail(
                    ctx,
                    deployFailureReason(reasonOf(error, ""), "the image would not build")
                );
            }
            built();
        } else {
            // buildpacks/static need a builder toolchain on the target; not yet wired.
            return fail(
                ctx,
                `build method "${plan.build.method}" is not yet supported on the compose runtime`
            );
        }

        // Kept under the release's own name before it runs, so the container is
        // on the immutable image and a rollback later finds exactly this. Built
        // on another machine, it is kept there and then carried here.
        const builtElsewhere = !kept && plan.build.method !== "image" && ctx.builder !== undefined;
        if (builtElsewhere) {
            imageTag = await pinRelease(imageTag, plan, { ...ctx, ports: buildPorts(ctx) });
            try {
                imageTag = await shipRelease(imageTag, plan, ctx);
            } catch (error) {
                return fail(
                    ctx,
                    deployFailureReason(reasonOf(error, ""), "the image could not be copied")
                );
            }
        } else if (!kept && !plan.hostNetwork) {
            imageTag = await pinRelease(imageTag, plan, ctx);
        }

        const refused =
            (await refuseRootImage(imageTag, plan, ctx)) ??
            (await askBeforeServe(imageTag, plan, ctx));
        if (refused) return fail(ctx, refused);
        const stopped = await runPreDeploy(ctx, plan, imageTag);
        if (stopped) return fail(ctx, stopped);
        const effectivePlan = await this.refineContainerPort(plan, imageTag, ctx);
        // One service per copy, since compose cannot scale a named container, and
        // beside each the port-80 forwarder when it has one - sending to the port
        // as read from the image, which is the one the service really listens on.
        const forwardTo =
            effectivePlan.forwardPort === undefined || !(await forwarderReady(ctx, sink))
                ? undefined
                : (effectivePlan.expose?.container ?? effectivePlan.forwardPort);
        const spec = withPortForwarders(
            expandReplicas(
                appComposeSpec(effectivePlan, imageTag, ctx.target.proxyNetwork),
                effectivePlan.aliasCopies
            ),
            forwardTo
        );
        // Establish any NAS mounts the volumes bind onto, before the container comes
        // up - so `<mount_root>/<id>/...` resolves onto the NAS, not an empty dir.
        // Which share was being mounted when it went wrong. A deploy can bind
        // more than one, and "a NAS volume could not be mounted" names none of
        // them.
        let mounting: { source: string } | null = null;
        try {
            for (const mount of plan.mounts ?? []) {
                mounting = mount;
                const done = step(`Mounting ${mount.kind.toUpperCase()} ${mount.source}`);
                const created = await ctx.ports.ensureMount(mount);
                done(created ? "mounted" : "already mounted");
            }
        } catch (error) {
            // The share is what the app's data lives on, so a container brought
            // up without it would write into an empty directory on the host and
            // look fine until somebody went looking for the files.
            //
            // Translated on the way out, because the mount helper's own words
            // send people to the wrong place: "Server abruptly closed the
            // connection" is what a machine that is switched off produces, and
            // it reads like a password problem.
            const share = mounting?.source ?? "the share";
            return fail(ctx, mountFailureReason(share, reasonOf(error, "")));
        }
        const started = step("Starting the containers");
        try {
            // Only an image a registry can hand out again is worth re-fetching. A
            // pinned one is got back by pulling its source and pinning it again; a
            // built or rolled-back one exists nowhere but this machine.
            const source = plan.build.imageRef;
            const refetch =
                !kept && plan.build.method === "image" && source
                    ? {
                          image: source,
                          again: async () => {
                              await ctx.ports.pull(source, sink);
                              if (imageTag !== source) await pinRelease(source, plan, ctx);
                          }
                      }
                    : null;
            await composeUpRetryingLease(ctx, spec, sink, refetch);
        } catch (error) {
            return fail(ctx, deployFailureReason(reasonOf(error, ""), "compose up failed"));
        }
        started();
        return { imageTag, effectivePlan, spec };
    }

    /**
     * When the user has not pinned a container port, refine the fallback guess from
     * the image's own declared exposed port (now that the image is present). If the
     * image exposes exactly one TCP port, publish to that - so `IP:port` reaches a
     * live socket instead of a dead one (the classic "deployed but not reachable"
     * cause: an image on 5601 mapped to 80). If it exposes several or none, keep the
     * guess and note it in the log, since we cannot know which the app serves on.
     */
    private async refineContainerPort(
        plan: AppDeployPlan,
        imageTag: string,
        ctx: RuntimeContext
    ): Promise<AppDeployPlan> {
        if (!plan.autoContainerPort || !plan.expose) return plan;
        let exposed: number[];
        try {
            exposed = await ctx.ports.inspectImage(imageTag);
        } catch {
            return plan;
        }
        if (exposed.length === 0) return plan;
        if (exposed.length > 1) {
            ctx.log(
                Buffer.from(
                    `Image exposes multiple ports (${exposed.join(", ")}); publishing container port ${plan.expose.container}. Set the container port explicitly if the app serves on a different one.\n`
                )
            );
            return plan;
        }
        const detected = exposed[0];
        if (detected === undefined || detected === plan.expose.container) return plan;
        ctx.log(
            Buffer.from(
                `Detected container port ${detected} from the image (was ${plan.expose.container}).\n`
            )
        );
        return { ...plan, expose: { ...plan.expose, container: detected } };
    }

    public async deployDatabase(plan: DbDeployPlan, ctx: RuntimeContext): Promise<DeployResult> {
        // Held from the pull until compose starts it, like an application.
        return holdImages(ctx.ports, () => this.bringUpDatabase(plan, ctx));
    }

    private async bringUpDatabase(plan: DbDeployPlan, ctx: RuntimeContext): Promise<DeployResult> {
        const sink = (chunk: Buffer): void => ctx.log(chunk);
        for (const image of dbPlanImages(plan)) {
            if (plan.keepImages && (await ctx.ports.hasImage?.(image).catch(() => true)) !== false)
                continue;
            await ctx.ports.pull(image, sink);
        }
        const spec = dbComposeSpec(plan, ctx.target.proxyNetwork);
        try {
            await composeUpRetryingLease(
                ctx,
                spec,
                sink,
                plan.keepImages
                    ? null
                    : { image: plan.image, again: () => ctx.ports.pull(plan.image, sink) }
            );
        } catch (error) {
            return fail(ctx, deployFailureReason(reasonOf(error, ""), "database deploy failed"));
        }
        // An engine that refuses to start exits after compose has returned, so
        // it counts only once it has stayed up, and what it printed goes into
        // the log where the diagnosis reads it. Every member, like every copy.
        const waited = timer(ctx)("Waiting for it to come up");
        for (const service of spec.services) {
            const ready = await waitUntilServing(ctx, service.name, {});
            if (!ready.ok) {
                waited("it did not");
                await tailIntoLog(ctx, service.name);
                return fail(ctx, ready.reason);
            }
        }
        waited();
        return { ok: true };
    }

    public async stop(ref: ServiceRef, ctx: RuntimeContext): Promise<void> {
        await ctx.ports.composeDown(ref.project, (chunk) => ctx.log(chunk));
    }

    public async remove(ref: ServiceRef, ctx: RuntimeContext): Promise<void> {
        await ctx.ports.composeDown(ref.project, (chunk) => ctx.log(chunk));
    }

    public async scale(): Promise<void> {
        // Replica scaling for plain compose is applied by re-rendering the spec
        // with N replicas on the next deploy; there is no live scale primitive in
        // the ports seam. Intentionally a no-op here.
        return undefined;
    }

    public async rollback(ref: ServiceRef, toImageTag: string, ctx: RuntimeContext): Promise<void> {
        // A rollback re-deploys a prior image tag; the pipeline supplies the full
        // plan for that tag and calls deployApplication again, so this hook only
        // records intent.
        ctx.log(Buffer.from(`rollback ${ref.name} -> ${toImageTag}\n`));
    }

    public async status(ref: ServiceRef, ctx: RuntimeContext): Promise<RuntimeStatus> {
        const inspect = await ctx.ports.inspect(ref.name);
        const state = parseContainerState(inspect);
        return { state: state.status, health: state.health };
    }
}
