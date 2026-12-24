import type { Client } from "./merge";

/** Whether a device is sent away right now: a list on a screen can outlive the time it names. */
export function isAway(client: Pick<Client, "timeoutUntil">, now = Date.now()): boolean {
    return client.timeoutUntil !== null && Date.parse(client.timeoutUntil) > now;
}
