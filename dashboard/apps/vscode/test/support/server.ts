/** A stub Polaris on a local port. */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export interface Seen {
    readonly method: string;
    readonly url: string;
    readonly authorization: string;
    readonly body: string;
}

export async function stubServer(handle: (request: Seen, response: ServerResponse) => void) {
    const seen: Seen[] = [];
    const server = createServer((request: IncomingMessage, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            const entry = {
                method: request.method ?? "",
                url: request.url ?? "",
                authorization: request.headers.authorization ?? "",
                body: Buffer.concat(chunks).toString("utf8")
            };
            seen.push(entry);
            handle(entry, response);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as { port: number };
    return {
        origin: `http://127.0.0.1:${address.port}`,
        seen,
        close: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve())))
    };
}

export function reply(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(typeof body === "string" ? body : JSON.stringify(body));
}
