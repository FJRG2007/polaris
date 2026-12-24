/**
 * Wake-on-LAN, sent from the host's own network.
 *
 * A magic packet is a broadcast, and a broadcast from the web container stays on
 * its Docker bridge. The mDNS responder is on the host's network and has node,
 * so the daemon is asked to run one fixed script there. The hardware and IP
 * addresses are its arguments, checked first and never part of the script.
 *
 * Server-only.
 */

import { isIPv4 } from "node:net";
import { macHex } from "@polaris/core";
import { HostdClient } from "@polaris/hostd-client";
import { responderContainer } from "@/lib/storage-whereabouts/neighbors";

/** Sends the packet three times to the whole network, to the broadcast address
 *  of the interface the device's address is on, and to that address. Exits 0
 *  when at least one left. */
export const WAKE_SCRIPT = `
const [mac, ip] = process.argv.slice(1);
const packet = Buffer.from("ff".repeat(6) + mac.repeat(16), "hex");
const number = (a) => a.split(".").reduce((n, part) => ((n << 8) | Number(part)) >>> 0, 0);
const text = (n) => [24, 16, 8, 0].map((bits) => (n >>> bits) & 255).join(".");
const targets = new Set(["255.255.255.255"]);
if (ip) {
    targets.add(ip);
    for (const one of Object.values(require("node:os").networkInterfaces()).flat()) {
        if (!one || one.internal || one.family !== "IPv4") continue;
        const mask = number(one.netmask);
        if ((number(one.address) & mask) >>> 0 !== (number(ip) & mask) >>> 0) continue;
        targets.add(text((number(ip) | ~mask) >>> 0));
    }
}
const socket = require("node:dgram").createSocket("udp4");
let sent = 0;
socket.on("error", () => process.exit(1));
socket.bind(0, () => {
    socket.setBroadcast(true);
    const all = [...targets].flatMap((target) => [target, target, target]);
    let left = all.length;
    for (const target of all)
        socket.send(packet, 9, target, (error) => {
            if (!error) sent += 1;
            if (--left === 0) process.exit(sent > 0 ? 0 : 1);
        });
});
`;

/** Whether a magic packet for `mac` left this server. False where it cannot be
 *  sent: no host daemon (the limited edition) or no responder. */
export async function sendWake(
    mac: string,
    address: string,
    client = new HostdClient()
): Promise<boolean> {
    const hex = macHex(mac);
    if (!hex) return false;
    try {
        const responder = await responderContainer(client);
        if ("reason" in responder) return false;
        const run = await client.execRun(responder.id, [
            "node",
            "-e",
            WAKE_SCRIPT,
            hex.toLowerCase(),
            isIPv4(address) ? address : ""
        ]);
        return run.code === 0;
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`tv: the wake packet could not be sent - ${reason}`);
        return false;
    }
}
