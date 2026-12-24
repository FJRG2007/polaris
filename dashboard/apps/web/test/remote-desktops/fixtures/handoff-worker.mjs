// A stand-in gateway worker for handoff.test.ts: every socket the supervisor
// hands over is answered as a TLS server, echoing each line prefixed with
// this worker's name, so a test can tell which worker serves a connection
// and that the handshake happened here, after the handoff.

import tls from "node:tls";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { acceptHandoffs } from "../../../desktop-handoff.mjs";

const name = process.env.WORKER_NAME || "worker";
const cert = readFileSync(join(import.meta.dirname, "test-computer.crt"));
const key = readFileSync(join(import.meta.dirname, "test-computer.key"));

acceptHandoffs((sock) => {
    const secure = new tls.TLSSocket(sock, { isServer: true, cert, key });
    secure.on("data", (chunk) => secure.write(`${name}:${chunk}`));
    secure.on("error", () => secure.destroy());
});
process.send?.("ready");
