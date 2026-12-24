/**
 * A service that runs on the host's own network.
 *
 * Only the Matter bridge does, because Matter finds a device by multicast on the
 * network the machine is on, and a container network never carries it. The host
 * daemon accepts the mode for that one image and for nothing else, in one shape
 * (see `crates/polaris-hostd/src/deploy.rs`); this is the plan that shape comes
 * from, so the two stay in step: no published port, no route, no network of
 * Polaris's, no names, no forwarder, and the registry's own image.
 */

import type { AppDeployPlan } from "./runtime/driver.js";

/** The plan of a service moved onto the host's network. Pure. The caller has
 *  already seen that every volume is a named one: dropping a share here would
 *  start the service on an empty folder. */
export function hostNetworkPlan(plan: AppDeployPlan): AppDeployPlan {
    return {
        ...plan,
        hostNetwork: true,
        // Tells the bridge to answer on loopback and the container bridges only,
        // not on every interface of a machine that is now on the LAN itself.
        env: { ...plan.env, BRIDGE_HOST_NETWORK: "1" },
        private: true,
        domains: [],
        waf: undefined,
        edge: undefined,
        networks: [],
        extraNetworks: undefined,
        networkAliases: undefined,
        alias: undefined,
        aliasCopies: undefined,
        forwardPort: undefined,
        awaitPort: undefined,
        extraPorts: undefined,
        command: undefined,
        limits:
            plan.limits?.cpus !== undefined || plan.limits?.memoryMb !== undefined
                ? { cpus: plan.limits.cpus, memoryMb: plan.limits.memoryMb }
                : undefined
    };
}
