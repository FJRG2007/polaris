/**
 * A transport that answers from a script of recorded replies, in the shapes the
 * vendors' documentation shows, and keeps every request it was sent.
 */

import type {
    Transport,
    TransportAnswer,
    TransportRequest
} from "@/lib/router/equipment/transport";

export interface Recorded {
    readonly status?: number;
    readonly body?: unknown;
    readonly cookies?: readonly string[];
    readonly headers?: Readonly<Record<string, string>>;
}

export type Route = (request: TransportRequest) => Recorded | undefined;

export function replay(...routes: Route[]): Transport & { sent: TransportRequest[] } {
    const sent: TransportRequest[] = [];
    const transport = async (request: TransportRequest): Promise<TransportAnswer> => {
        sent.push(request);
        for (const route of routes) {
            const answer = route(request);
            if (!answer) continue;
            const headers = answer.headers ?? {};
            return {
                status: answer.status ?? 200,
                cookies: answer.cookies ?? [],
                header: (name) => headers[name.toLowerCase()] ?? null,
                text:
                    answer.body === undefined
                        ? ""
                        : typeof answer.body === "string"
                          ? answer.body
                          : JSON.stringify(answer.body)
            };
        }
        return {
            status: 404,
            cookies: [],
            header: () => null,
            text: '{"error":404,"message":"Not Found"}'
        };
    };
    return Object.assign(transport, { sent });
}

/** Matches a method and a path ending, ignoring the query. */
export function on(method: string, path: string, answer: Recorded): Route {
    return (request) =>
        request.method === method && request.url.split("?")[0]!.endsWith(path) ? answer : undefined;
}

/* RouterOS replies, as the REST API page prints them: every value a string. */

export const ROS_RESOURCE = {
    "board-name": "CCR2004-16G-2S+",
    "cpu-load": "7",
    "free-memory": "3221225472",
    "total-memory": "4294967296",
    uptime: "1d7h44m20s",
    version: "7.16.1 (stable)"
};

export const ROS_INTERFACES = [
    { ".id": "*1", name: "ether1", type: "ether", running: "true", disabled: "false", mtu: "1500" },
    { ".id": "*2", name: "ether2", type: "ether", running: "true", disabled: "false", mtu: "1500" },
    {
        ".id": "*3",
        name: "ether3",
        type: "ether",
        running: "false",
        disabled: "false",
        mtu: "1500"
    },
    {
        ".id": "*11",
        name: "sfp-sfpplus1",
        type: "ether",
        running: "true",
        disabled: "false",
        mtu: "1500"
    },
    {
        ".id": "*12",
        name: "sfp-sfpplus2",
        type: "ether",
        running: "false",
        disabled: "true",
        mtu: "1500"
    },
    {
        ".id": "*20",
        name: "bridge",
        type: "bridge",
        running: "true",
        disabled: "false",
        mtu: "1500"
    }
];

export const ROS_ADDRESSES = [
    { ".id": "*1", address: "192.168.88.1/24", interface: "bridge", disabled: "false" },
    {
        ".id": "*2",
        address: "100.79.12.4/10",
        interface: "ether2",
        disabled: "false",
        dynamic: "true"
    },
    {
        ".id": "*3",
        address: "203.0.113.20/24",
        interface: "ether1",
        disabled: "false",
        dynamic: "true"
    }
];

export const ROS_DHCP_CLIENTS = [
    {
        ".id": "*1",
        interface: "ether1",
        status: "bound",
        address: "203.0.113.20/24",
        gateway: "203.0.113.1"
    },
    {
        ".id": "*2",
        interface: "ether2",
        status: "bound",
        address: "100.79.12.4/10",
        gateway: "100.64.0.1"
    }
];

export const ROS_ROUTES = [
    {
        ".id": "*80000001",
        "dst-address": "0.0.0.0/0",
        gateway: "203.0.113.1",
        active: "true",
        dynamic: "true",
        distance: "1"
    },
    {
        ".id": "*80000002",
        "dst-address": "0.0.0.0/0",
        gateway: "100.64.0.1",
        active: "false",
        dynamic: "true",
        distance: "2"
    },
    {
        ".id": "*80000003",
        "dst-address": "192.168.88.0/24",
        gateway: "bridge",
        active: "true",
        dynamic: "true"
    }
];

/* UniFi controller replies, wrapped the way the controller wraps every answer. */

export function enveloped(data: unknown[]): { meta: { rc: string }; data: unknown[] } {
    return { meta: { rc: "ok" }, data };
}

export const UNIFI_DEVICES = [
    {
        _id: "65a000000000000000000001",
        mac: "AC:8B:A9:00:00:01",
        model: "U7PRO",
        name: "Hallway",
        type: "uap",
        ip: "192.168.10.20",
        version: "8.0.0",
        state: 1,
        adopted: true,
        uptime: 3600,
        num_sta: 12
    },
    {
        _id: "65a000000000000000000002",
        mac: "ac:8b:a9:00:00:02",
        model: "U7PRO",
        type: "uap",
        state: 2,
        adopted: false
    }
];

export const UNIFI_WLANS = [
    {
        _id: "65a000000000000000000010",
        name: "Home",
        enabled: true,
        security: "wpapsk",
        wpa_mode: "wpa2",
        wpa3_support: true,
        wpa3_transition: true,
        networkconf_id: "65a000000000000000000020"
    }
];

export const UNIFI_NETWORKS = [
    {
        _id: "65a000000000000000000020",
        name: "Home",
        purpose: "vlan-only",
        vlan_enabled: true,
        vlan: 10
    },
    { _id: "65a000000000000000000021", name: "Default", purpose: "corporate" }
];
