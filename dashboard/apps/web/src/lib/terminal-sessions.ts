/**
 * The web app's side of long-lived server shells. The sessions themselves live
 * in the process holding the SSH channels (`terminal-sessions.mjs`): the shell
 * host, or the sidecar beside this app. The user id always comes from the
 * caller's session here, never from the browser, and each filters every answer
 * by it.
 */

import { z } from "zod";
import { ensureDesktopGatewayKey } from "@/lib/remote-desktops-gateway-key";

/** One session as the terminal screen lists it. */
export const terminalSessionSchema = z.object({
    id: z.string().uuid(),
    name: z.string().nullable(),
    number: z.number().int().positive(),
    mode: z.enum(["ssh", "ssh-root"]),
    createdAt: z.string(),
    lastActiveAt: z.string(),
    attached: z.boolean()
});
export type TerminalSession = z.infer<typeof terminalSessionSchema>;

const listSchema = z.object({
    sessions: z.array(terminalSessionSchema),
    /** Sessions this user holds on every server, against the cap. */
    used: z.number().int().nonnegative(),
    cap: z.number().int().positive(),
    idleMinutes: z.number().int().positive()
});
export type TerminalSessionList = z.infer<typeof listSchema>;

/** The sidecar could not be reached or answered something unexpected. */
export class SidecarUnavailable extends Error {}

/** A process holding shells, and the key it is asked with. */
interface Holder {
    url: string;
    key: string;
}

/**
 * The two places shells live: the shell host, in a container an update leaves
 * alone, and the sidecar inside this one, which takes them where that container
 * is missing (the limited edition) or not yet healthy. The shell host never
 * holds the auth secret: it is asked with the key on the volume they share.
 */
async function holders(): Promise<Holder[]> {
    const secret = process.env.POLARIS_AUTH_SECRET ?? "";
    const shared = await ensureDesktopGatewayKey();
    const host = process.env.POLARIS_SHELL_HOST_URL || "http://shell-host:3003";
    const port = Number(process.env.POLARIS_WS_PORT || 3001);
    return [
        ...(shared ? [{ url: host, key: shared }] : []),
        { url: `http://127.0.0.1:${port}`, key: secret }
    ];
}

function call(holder: Holder, query: string, body?: unknown): Promise<Response | null> {
    return fetch(`${holder.url}/internal/terminal-sessions${query}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", "x-internal-key": holder.key },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        cache: "no-store",
        signal: AbortSignal.timeout(3_000)
    }).catch(() => null);
}

export async function listTerminalSessions(
    userId: string,
    hostId: string
): Promise<TerminalSessionList> {
    const query = `?${new URLSearchParams({ userId, hostId })}`;
    const lists = await Promise.all(
        (await holders()).map(async (holder) => {
            const res = await call(holder, query);
            if (!res?.ok) return null;
            const parsed = listSchema.safeParse(await res.json().catch(() => null));
            return parsed.success ? parsed.data : null;
        })
    );
    const answered = lists.filter((list): list is TerminalSessionList => list !== null);
    const first = answered[0];
    if (!first) throw new SidecarUnavailable();
    return {
        ...first,
        sessions: answered
            .flatMap((list) => list.sessions)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        used: answered.reduce((total, list) => total + list.used, 0)
    };
}

/** Rename or close one of this user's sessions. False when it is not theirs or
 *  has already ended - the two are not told apart. */
export async function changeTerminalSession(
    userId: string,
    change:
        | { action: "rename"; hostId: string; id: string; name: string }
        | { action: "close"; hostId: string; id: string }
): Promise<boolean> {
    let answered = false;
    for (const holder of await holders()) {
        const res = await call(holder, "", { userId, ...change });
        if (res?.ok) return true;
        if (res?.status === 404) answered = true;
    }
    if (!answered) throw new SidecarUnavailable();
    return false;
}

/**
 * Close every terminal this account has open, of every kind - its account was
 * banned or its sessions ended (VULN-0038). Best effort: a process that cannot
 * be reached finds out on its own within a minute (`endedTerminalAccounts`).
 */
export async function endTerminalSessions(userId: string): Promise<void> {
    await Promise.all(
        (await holders()).map((holder) => call(holder, "", { action: "end-user", userId }))
    );
}

/** Which of these accounts may no longer hold a terminal: banned, or gone. */
export async function endedTerminalAccounts(userIds: readonly string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const { prisma } = await import("@polaris/db");
    const standing = await prisma.user.findMany({
        where: { id: { in: [...userIds] }, bannedAt: null },
        select: { id: true }
    });
    const fine = new Set(standing.map((user) => user.id));
    return userIds.filter((id) => !fine.has(id));
}
