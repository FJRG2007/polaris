/**
 * A RouterOS REST API that keeps what it is sent: a record added shows in the next
 * read (before `place-before` when it names one), and one removed is gone. For a
 * service that reads the router again between two writes. Every request is kept.
 */

import type {
    Transport,
    TransportAnswer,
    TransportRequest
} from "@/lib/router/equipment/transport";

type Records = Record<string, string>[];

export interface StatefulRouter extends Transport {
    readonly sent: TransportRequest[];
    readonly menus: Map<string, Records>;
    /** Paths (without `/rest`) whose request fails, as RouterOS refuses a write. */
    readonly failing: Set<string>;
}

const answer = (status: number, body: unknown): TransportAnswer => ({
    status,
    cookies: [],
    header: () => null,
    text: body === undefined ? "" : JSON.stringify(body)
});

export function statefulRouter(initial: Record<string, Records> = {}): StatefulRouter {
    const menus = new Map(Object.entries(initial).map(([menu, records]) => [menu, [...records]]));
    const failing = new Set<string>();
    const sent: TransportRequest[] = [];
    let next = 0x100;
    const transport = async (request: TransportRequest): Promise<TransportAnswer> => {
        sent.push(request);
        const path = request.url.split("?")[0]!.replace(/^.*\/rest/, "");
        if (failing.has(`${request.method} ${path}`))
            return answer(400, { error: 400, message: "Bad Request", detail: "refused" });
        if (path === "/execute") return answer(200, { ret: "*5F" });
        if (path === "/system/script/job") return answer(200, [{ ".id": "*5F" }]);
        if (path === "/system/script/job/*5F") return answer(200, {});
        if (path === "/system/resource") return answer(200, { version: "7.16" });
        const body = request.body ? (JSON.parse(request.body) as Record<string, string>) : {};
        if (request.method === "GET") return answer(200, menus.get(path) ?? []);
        if (request.method === "PUT") {
            const records = menus.get(path) ?? [];
            const { "place-before": before, ...fields } = body;
            const made = { ".id": `*${(next++).toString(16).toUpperCase()}`, ...fields };
            const at = before ? records.findIndex((one) => one[".id"] === before) : -1;
            if (at === -1) records.push(made);
            else records.splice(at, 0, made);
            menus.set(path, records);
            return answer(201, made);
        }
        const id = path.slice(path.lastIndexOf("/") + 1);
        const menu = path.slice(0, path.lastIndexOf("/"));
        const records = menus.get(menu) ?? [];
        const at = records.findIndex((one) => one[".id"] === id);
        if (at === -1) return answer(404, { error: 404, message: "Not Found" });
        if (request.method === "DELETE") records.splice(at, 1);
        else records[at] = { ...records[at]!, ...body };
        return answer(200, {});
    };
    return Object.assign(transport, { sent, menus, failing });
}
