/**
 * Where a "Claude (your subscription)" turn runs: on the person's own computer
 * when one of them is online with the runner (`turns.ts`), which keeps the
 * turn on their machine and their own sign-in; otherwise on the Polaris server
 * (`server-turns.ts`) with the subscription they linked for Polar Code. With
 * neither there is nowhere to run it, and the picker does not offer it.
 *
 * Server-only.
 */

import { subscriptionRunnerFor } from "@/lib/polar/claude-subscription/turns";
import { SUBSCRIPTION_ENV } from "@/lib/polar/claude-subscription/server-turns";

export type SubscriptionRoute = { kind: "computer"; runnerId: string } | { kind: "server" } | { kind: "none" };

/** What the choice reads. Tests replace it. */
export interface RouteDeps {
    /** The person's online computer that runs subscription turns, if any. */
    runnerFor(userId: string): Promise<string | null>;
    /** Whether the person has a Claude subscription linked for Polar Code. */
    linked(userId: string): Promise<boolean>;
    /** Whether this server can run Claude Code at all. */
    serverSupported(): boolean | Promise<boolean>;
}

/** The choice itself: the computer first, the server second. Pure. */
export function chooseRoute(runnerId: string | null, server: boolean): SubscriptionRoute {
    if (runnerId) return { kind: "computer", runnerId };
    return server ? { kind: "server" } : { kind: "none" };
}

/** The real lookups. The stored sign-in and the platform check load on use:
 *  a person whose computer answers never needs them. */
const defaultDeps: RouteDeps = {
    runnerFor: (userId) => subscriptionRunnerFor(userId),
    linked: async (userId) => (await import("@/lib/agents/model-keys")).holdsSignin(userId, SUBSCRIPTION_ENV),
    serverSupported: async () => (await import("@/lib/polar/claude-subscription/server-runtime")).serverSdkSupported()
};

/** Where this person's next subscription turn runs. A lookup that fails
 *  counts as "not there", never as an error. A turn of one named account runs
 *  where that account's token is: on the server, whenever the server can run
 *  it; a computer only has its own sign-in, so it answers that turn only when
 *  the server cannot. */
export async function subscriptionRouteFor(userId: string, deps?: RouteDeps, account?: string): Promise<SubscriptionRoute> {
    const read = deps ?? defaultDeps;
    if (account) {
        const server = await Promise.resolve(read.serverSupported()).catch(() => false);
        if (server) return chooseRoute(null, true);
    }
    const runnerId = await read.runnerFor(userId).catch(() => null);
    if (runnerId) return chooseRoute(runnerId, false);
    let server = false;
    try {
        server = (await read.serverSupported()) && (await read.linked(userId));
    } catch {
        server = false;
    }
    return chooseRoute(null, server);
}
