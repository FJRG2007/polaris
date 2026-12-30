/**
 * The shell host: server terminals in a process of their own, in a container an
 * update does not recreate, so a shell keeps its socket, its screen and whatever
 * is running while Update replaces the dashboard.
 *
 * The edge sends it the sockets that ask for a server shell (`?shell=1` on the
 * terminal path); the web app lists, renames and closes its sessions over the
 * compose network. It holds no secret of its own: the key is the one the
 * dashboard writes on the volume it shares with it (and with the remote desktop
 * gateway), and until it is there the host reports unhealthy and the edge keeps
 * shells on the dashboard's own sidecar.
 */

import { WebSocketServer } from "ws";
import { createServer } from "node:http";
import { endedAccounts, attachServerShell, readBody, sessionsRequest } from "./terminal-sessions.mjs";

export const SHELL_PATH = "/api/deploy/ws";

/**
 * @param {{
 *   sessions: ReturnType<typeof import("./terminal-sessions.mjs").createSessionRegistry>,
 *   secret: () => string,
 *   redeem: (token: string) => Promise<any>,
 *   openSsh: (ticket: any, ws: any) => Promise<any>,
 *   base: string
 * }} options
 */
export function createShellHost({ sessions, secret, redeem, openSsh, base }) {
    /** Shells being opened: not sessions yet, and not to be restarted under. */
    let opening = 0;

    const send = (res, status, body) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
    };

    const server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://shell-host");
        if (url.pathname === "/healthz") return send(res, secret() ? 200 : 503, { ok: Boolean(secret()) });
        void sessionsRequest(sessions, secret(), {
            method: req.method,
            url,
            key: String(req.headers["x-internal-key"] ?? ""),
            readBody: () => readBody(req)
        })
            .then(({ status, body }) => send(res, status, body))
            .catch(() => send(res, 500, { error: "request failed" }));
    });

    const wss = new WebSocketServer({
        noServer: true,
        // Accept and echo the offered subprotocol (the ticket token).
        handleProtocols: (protocols) => [...protocols][0] ?? false
    });
    server.on("upgrade", (req, socket, head) => {
        if (new URL(req.url ?? "/", "http://shell-host").pathname !== SHELL_PATH) return void socket.destroy();
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    });
    wss.on("connection", async (ws, req) => {
        ws.on("error", (err) => console.error(`polaris shell: socket error - ${err?.message ?? err}`));
        const token = String(req.headers["sec-websocket-protocol"] ?? "")
            .split(",")[0]
            .trim();
        const ticket = token ? await redeem(token) : null;
        if (!ticket || (ticket.mode !== "ssh" && ticket.mode !== "ssh-root")) {
            ws.close(4001, "invalid ticket");
            return;
        }
        opening += 1;
        try {
            await attachServerShell(sessions, openSsh, ticket, ws, { restore: true });
        } finally {
            opening -= 1;
        }
    });

    return {
        server,
        /** Whether nothing would be lost by restarting now. */
        idle: () => opening === 0 && sessions.size() === 0,
        /** Close the shells of accounts ended since (VULN-0038). */
        async checkStanding() {
            const internalKey = secret();
            if (!internalKey) return;
            const userIds = sessions.userIds();
            for (const userId of await endedAccounts({ base, internalKey, userIds })) sessions.endUser(userId);
        }
    };
}
