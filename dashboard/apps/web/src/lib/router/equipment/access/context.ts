/**
 * What the access rules need to know about a router that is not in the device list:
 * which devices the network stands on (its access points, never kept out), and, per
 * network, the VLAN interface the drop matches and the addresses Polaris itself uses
 * there. Server-only.
 */

import { nativeView } from "../inform/service";
import { macOf } from "../clients/merge";
import { legAddress } from "../legs";
import { namesOf } from "../networks";
import { storedPlan } from "../network-service";

export interface AccessContext {
    readonly exempt: ReadonlySet<string>;
    readonly facts: Readonly<Record<string, { iface: string; extra: string[] }>>;
}

export const NO_CONTEXT: AccessContext = { exempt: new Set(), facts: {} };

export async function accessContext(routerId: string): Promise<AccessContext> {
    const [plan, view] = await Promise.all([storedPlan(routerId), nativeView()]);
    return {
        exempt: new Set(view.devices.flatMap((one) => macOf(one.mac) ?? [])),
        facts: Object.fromEntries(
            plan.networks.map((one) => {
                const leg = legAddress(one);
                return [one.id, { iface: namesOf(one).vlanInterface, extra: leg ? [leg] : [] }];
            })
        )
    };
}
