"use client";

/**
 * The ports the game servers answer on, in the app's settings: the port policy,
 * the host ranges and which servers are reachable from outside. The card itself
 * is the dashboard's, since it reads the edge and the hosts; it draws nothing on
 * a deployment that runs no game server.
 */

import { hostUi } from "@polaris/app-host/client";

export function GamePortsSection() {
    return <hostUi.adminGamePorts.GamePortsCard />;
}
