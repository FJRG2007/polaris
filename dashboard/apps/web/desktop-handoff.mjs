/**
 * Handing a remote desktop connection from the process that accepted it to
 * the worker that serves it.
 *
 * The supervisor owns the listening socket and outlives the worker that runs
 * the gateway's code, so swapping that code never closes the port. It accepts
 * with `pauseOnConnect`, so not one byte is read before the socket travels:
 * the TLS handshake (and every WebSocket frame after it) happens in the worker
 * alone, and the supervisor holds no TLS or HTTP state to lose. The socket
 * itself crosses with `child.send("socket", sock)`, Node's own handle passing
 * over the IPC channel (the same mechanism the `cluster` module uses).
 *
 * desktop-gateway-service.mjs runs both halves: its supervisor listens with
 * `createHandoffServer`, and each worker it forks takes sockets with
 * `acceptHandoffs`.
 */

import net from "node:net";

/** The IPC message a handed-over socket travels with. */
export const HANDOFF_MESSAGE = "polaris-desktop-socket";

/**
 * The supervisor's listener. Each connection goes to the worker `pick` names
 * at that moment; with none, or if the handoff fails, the connection is
 * closed rather than held.
 * @param {() => import("node:child_process").ChildProcess|null} pick
 * @returns {net.Server}
 */
export function createHandoffServer(pick) {
    return net.createServer({ pauseOnConnect: true }, (sock) => {
        const child = pick();
        if (!child?.connected) return void sock.destroy();
        try {
            child.send(HANDOFF_MESSAGE, sock, { keepOpen: false }, (err) => {
                if (err) sock.destroy();
            });
        } catch {
            sock.destroy();
        }
    });
}

/**
 * The worker's half: every socket the supervisor hands over, resumed and given
 * to `onSocket` (an HTTP server's `emit("connection", sock)` in the gateway).
 * @param {(sock: net.Socket) => void} onSocket
 * @returns {() => void} stops listening for handoffs
 */
export function acceptHandoffs(onSocket) {
    const onMessage = (msg, sock) => {
        if (msg !== HANDOFF_MESSAGE || !(sock instanceof net.Socket)) return;
        onSocket(sock);
        sock.resume();
    };
    process.on("message", onMessage);
    return () => process.off("message", onMessage);
}
