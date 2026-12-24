/**
 * The hostname a guest signs in on: the first public name the dashboard answers
 * on, which the edge serves with a public certificate. Null when there is none,
 * and then no account is asked for anywhere on the guest network.
 *
 * Server-only.
 */

import { dashboardHosts } from "@/lib/domain-edge";

export async function signInHost(): Promise<string | null> {
    return (await dashboardHosts())[0] ?? null;
}
