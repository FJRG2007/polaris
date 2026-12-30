/**
 * The SSH shell behind a server terminal, and how a terminal ticket is redeemed.
 * Shared by the two processes that hold server shells: the dashboard's sidecar
 * (`ws-server.mjs`) and the shell host (`shell-host-service.mjs`).
 */

import { clampDim, classifySshFailure, openCommandPty, openRootShell, openShell, openSshClient } from "@polaris/ssh";

/**
 * A shell on a registered server. The pinned host key travels with the ticket, so
 * the sidecar verifies the server exactly as the rest of Polaris does rather than
 * connecting blind - a terminal is the one place where trusting the wrong machine
 * means typing at it.
 */
export async function openSshSession(ticket, ws) {
    const target = ticket.ssh;
    if (!target) {
        ws.close(4004, "server unavailable");
        return null;
    }
    let client;
    try {
        client = await openSshClient({
            host: target.host,
            port: target.port,
            username: target.username,
            auth: target.privateKey
                ? { method: "key", privateKey: target.privateKey, passphrase: target.passphrase }
                : { method: "password", password: target.password },
            // An empty array means "pinning required, nothing known", which the
            // client refuses. A host with no pinned key is a bug, and a terminal
            // is the last place to paper over it by trusting whatever answers.
            pinnedHostKey: target.hostKey ?? []
        });
        // Which of the two the ticket says, never what the client asked for: the
        // web app already refused a root ticket for a server that was never granted
        // sudo, and that decision is not one to re-take here on weaker information.
        const asRoot = ticket.mode === "ssh-root";
        // One program the web app named in the ticket (a virtual machine's
        // console), each word quoted, run as root: through sudo unless the login is root.
        const channel =
            ticket.mode === "host-command"
                ? await openCommandPty(client, ticket.argv ?? [], { root: target.username !== "root" })
                : asRoot
                  ? await openRootShell(client)
                  : await openShell(client);
        console.error(
            `polaris shell: ${asRoot ? "root shell" : "shell"} open on ${target.username}@${target.host}`
        );
        return {
            stream: channel,
            resize: (cols, rows) =>
                channel.setWindow(clampDim(rows, 24, 300), clampDim(cols, 80, 500), 0, 0),
            close: () => {
                channel.end();
                client.end();
            }
        };
    } catch (error) {
        // Signed in but no shell (sudo refused, channel limit): the connection
        // itself is still up, and nothing else would ever end it.
        try {
            client?.end();
        } catch {
            // Already gone.
        }
        console.error(`polaris shell: ssh failed for ${target.host}:`, error?.message ?? error);
        // The reason is a word the panel turns into a sentence, never the error
        // itself, which names addresses and internals. The upgrade has already
        // been accepted by now, so this close is the only thing the browser
        // learns - a bare close read as "disconnected" with nothing to act on.
        ws.close(4003, SSH_CLOSE_REASONS[classifySshFailure(error)]);
        return null;
    }
}

/** What a failed server shell closes with, by `classifySshFailure` kind. Read
 *  by the terminal panel, which owns the words; "could not open a shell on the
 *  server" is what this said for every kind before they were told apart. */
const SSH_CLOSE_REASONS = {
    unreachable: "server unreachable",
    identity: "server identity changed",
    login: "server refused the login",
    other: "could not open a shell on the server"
};

/**
 * Redeem a one-shot ticket at the web app: neither process can query Prisma or
 * decrypt a credential itself. Null when it is refused or the app is unreachable.
 * @param {{ base: string, key: string, token: string }} options
 */
export async function redeemTicket({ base, key, token }) {
    try {
        const res = await fetch(`${base}/api/deploy/terminal/redeem`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-internal-key": key },
            body: JSON.stringify({ token }),
            signal: AbortSignal.timeout(15_000)
        });
        if (!res.ok) return null;
        return await res.json();
    } catch {
        return null;
    }
}
