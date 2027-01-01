/**
 * The container a container session runs in, wherever it was placed.
 *
 * One spec for both of the ways one comes up: a session started straight away
 * (`SESSION_BOOT`, its environment in the container's) and a spare started
 * ahead of it (`SPARE_BOOT`, its environment written later - see
 * `session-spares`). Shared so the two cannot drift on the mounts, the limits
 * or the name the rest of the runtime finds the container by.
 */

import { savedImageFor } from "./machine/saved-image";
import { machineStarted } from "./machine/fit";
import { sessionShape } from "./machine/shape";
import * as commands from "./session-commands";
import { sealedNetwork, sessionNetwork, sessionNetworks } from "./session-network";
import type { EgressPolicy } from "./environments/network";
import { EGRESS_PROXY_COMMAND, egressProxyEnv, type InjectedHeader } from "./environments/egress-proxy";
import { upWithSessionImage } from "./session-image";
import { withContainerPorts } from "./session-ports";
import type { ComposePullPolicy, ComposeSpecService } from "@polaris/deploy";

/** Stamped on every session container, so the sweep finds them by label. */
export const LABEL_KEY = "polaris.agent-session";

/** Said by the daemon when the box has no address range left for a network. */
function networkRefused(error: unknown): boolean {
    return error instanceof Error && /could not create network/i.test(error.message);
}

/** What decides where a container goes and whose home it opens on. */
export interface ContainerTarget {
    readonly id: string;
    /** The pool server, or null for this box. See `session-placement`. */
    readonly hostId: string | null;
    readonly ownerId: string | null;
    readonly sharedHome: boolean;
}

/**
 * Where a session goes on the network. Open: its own private network (for the
 * preview) or the engine's default. Sealed, for an environment that restricts
 * the network: the session is ONLY on a network created with no route out
 * (`sealedNetwork`), and its egress proxy is on that one and on the
 * session's ordinary one, so the proxy is the one way anywhere. Pure, so the
 * layout - the session never on a network with a route - is asserted.
 */
export function containerNetworks(
    target: { id: string },
    policy: EgressPolicy | null,
    open: string[]
): { session: string[]; proxy: string[] | null; project: string[] } {
    if (!policy) return { session: open, proxy: null, project: open };
    const sealed = sealedNetwork(target.id);
    const outward = sessionNetwork(target.id);
    return { session: [sealed], proxy: [sealed, outward], project: [sealed, outward] };
}

/** The egress proxy's service, beside a sealed session or one whose
 *  environment holds network secrets (a null policy: open, everything
 *  tunneled). Small, and restarted with it: a session whose proxy is gone
 *  reaches nothing, which is safe. The network secrets are in ITS
 *  environment, never the session's. */
export function egressService(
    target: { id: string },
    image: string,
    pullPolicy: ComposePullPolicy,
    policy: EgressPolicy | null,
    networks: string[],
    injection: readonly InjectedHeader[] = []
): ComposeSpecService {
    return {
        name: commands.egressServiceName(target.id),
        image,
        pullPolicy,
        env: egressProxyEnv(policy, injection),
        ports: [],
        volumes: [],
        labels: { [LABEL_KEY]: target.id },
        command: [...EGRESS_PROXY_COMMAND],
        networks,
        restart: "unless-stopped",
        cpus: 0.5,
        memoryMb: 256
    };
}

/** Bring the container up with `env` and `script`. With a `policy`, sealed
 *  behind its egress proxy, and never anything less: a network that cannot be
 *  made fails the start rather than starting it open. With network secrets
 *  (`injection`), its proxy beside it on its own networks to add them. */
export async function startContainer(
    target: ContainerTarget,
    env: Record<string, string>,
    script: string,
    policy: EgressPolicy | null = null,
    injection: readonly InjectedHeader[] = []
): Promise<void> {
    const name = commands.sessionContainerName(target.id);
    const limits = await sessionShape(target.id);
    const hostId = target.hostId;
    // One saved on another server is not there to start from.
    const chosen = await savedImageFor(target.id);
    const saved = chosen && chosen.hostId === hostId ? chosen : null;
    const up = (open: string[]) => {
        const layout = containerNetworks(target, policy, open);
        // Unsealed with network secrets: the proxy on the session's own
        // networks (or the project's default one), reached by name.
        const proxyNetworks = layout.proxy ?? (injection.length > 0 ? open : null);
        const compose = (image: string, pullPolicy: ComposePullPolicy) =>
                withContainerPorts(hostId, (ports) =>
                    ports.composeUp({
                        project: name,
                        services: [
                            {
                                name,
                                image,
                                pullPolicy,
                                env,
                                ports: [],
                                // The one thing that outlives the session. See `AGENT_HOME`:
                                // the sign-in, the installed tools and Enigma's own settings
                                // live here, per account, so the second session starts signed in
                                // and in seconds rather than minutes.
                                volumes: [
                                    {
                                        // The machine everybody shares, or this account's own.
                                        // Which of the two was settled when the session was
                                        // created and is stored on it, so it cannot change
                                        // under a session that is already running.
                                        //
                                        // Otherwise: whoever started it, which is whose
                                        // credentials the session spends. A session from before
                                        // that was recorded gets a home of its own rather than
                                        // joining a shared one - an empty key would put every
                                        // such session in the same directory, which is one
                                        // person's sign-in in another person's terminal.
                                        source: target.sharedHome
                                            ? commands.SHARED_HOME_SOURCE
                                            : commands.agentHomeSource(
                                                  target.ownerId ?? `session-${target.id}`
                                              ),
                                        target: commands.AGENT_HOME,
                                        kind: "bind" as const
                                    },
                                    // The checkout and Polaris's files for it, on the box
                                    // rather than in the container's own layer, so a
                                    // container that is recreated comes back to the same
                                    // work. Removed when the work has been saved.
                                    {
                                        source: commands.sessionCheckoutSource(target.id),
                                        target: commands.SESSION_ROOT,
                                        kind: "bind" as const
                                    }
                                ],
                                labels: { [LABEL_KEY]: target.id },
                                command: commands.bootArgv(script),
                                networks: layout.session,
                                // Back after a reboot of the box. The checkout is on the
                                // box, so the boot finds it and reopens on it rather than
                                // cloning over it - see PREPARE_WORKTREE - and the agent
                                // comes back on the conversation it was in.
                                restart: "unless-stopped",
                                // Bounded, so one session building something enormous slows
                                // itself rather than every app on the box. See
                                // `sessionLimits` for where the numbers come from.
                                cpus: limits.cpus,
                                memoryMb: limits.memoryMb
                            },
                            ...(proxyNetworks
                                ? [egressService(target, image, pullPolicy, policy, proxyNetworks, injection)]
                                : [])
                        ],
                        volumes: [],
                        networks: layout.project
                    })
                );
        // A saved machine exists only where it was saved, so it is never pulled.
        if (saved) return compose(saved.image, "never");
        return upWithSessionImage(
            compose,
            (image) => withContainerPorts(hostId, (ports) => ports.pull(image)),
            { machine: commands.SESSION_MACHINE_IMAGE, fallback: commands.SESSION_IMAGE },
            Date.now,
            hostId ?? undefined
        );
    };
    const networks = sessionNetworks(target);
    try {
        await up(networks);
    } catch (error) {
        // A box out of address ranges still starts the session; only its
        // preview is missing, and the workspace says so. Never a sealed one:
        // without its networks it would start with a route out.
        if (policy || networks.length === 0 || !networkRefused(error)) throw error;
        console.error(`[agent-session] ${target.id}: started without its own network:`, error);
        await up([]);
    }
    await machineStarted(target.id);
}
