"use server";

import { z } from "zod";
import { publicLimit } from "@/lib/public-limit";
import { openLink, type WifiShareCredentials } from "@/lib/router/wifi-share";

/**
 * Spends a one-time link and answers with the network. Counted per address like
 * the page itself; a dead link and a malformed one answer the same.
 */
export async function openWifiLinkAction(
    token: unknown
): Promise<{ credentials: WifiShareCredentials | null; busy?: true }> {
    const parsed = z.string().min(20).max(100).safeParse(token);
    if (!parsed.success) return { credentials: null };
    if (await publicLimit("wifi-link-open", 20)) return { credentials: null, busy: true };
    return { credentials: await openLink(parsed.data) };
}
