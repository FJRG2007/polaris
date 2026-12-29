/**
 * Which machine a server's page is about: this one, or a server of the caller's.
 *
 * Server-only.
 */

import { z } from "zod";
import { listHosts } from "@/lib/host-service";
import { LOCAL_SERVER_ID } from "@polaris/core";
import { LOCAL_MACHINE } from "@/lib/deploy/image-store-lock";

const machineSchema = z.union([
    z.literal(LOCAL_SERVER_ID),
    z.literal(LOCAL_MACHINE),
    z.string().uuid()
]);

/** The machine named, or null when it is not the caller's. */
export async function machineOf(server: unknown, userId: string): Promise<string | null> {
    const parsed = machineSchema.safeParse(typeof server === "string" ? server.trim() : server);
    if (!parsed.success) return null;
    if (parsed.data === LOCAL_SERVER_ID || parsed.data === LOCAL_MACHINE) return LOCAL_MACHINE;
    const own = await listHosts(userId);
    return own.some((host) => host.id === parsed.data) ? parsed.data : null;
}
