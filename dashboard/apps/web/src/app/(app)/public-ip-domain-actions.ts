"use server";

/**
 * The domain to move to, for a browser using Polaris on the server's bare
 * public address (lib/public-ip-access). Null on any other address, and while
 * there is no domain.
 */

import { requireUser } from "@/lib/session";
import { clientHost } from "@/lib/request-context";
import { publicIpv4Host } from "@/lib/public-ip-access-token";

export async function publicIpDomainAction(): Promise<string | null> {
    await requireUser();
    if (!publicIpv4Host(await clientHost())) return null;
    const { dashboardHosts } = await import("@/lib/domain-edge");
    return (await dashboardHosts())[0] ?? null;
}
