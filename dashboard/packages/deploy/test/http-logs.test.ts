import { describe, expect, it } from "vitest";
import { bucketHttpMetrics, parseHttpLogs, type HttpLogEntry } from "../src/http-logs.js";

function entry(over: Partial<HttpLogEntry>): HttpLogEntry {
    return {
        time: null,
        ip: "1.2.3.4",
        method: "GET",
        path: "/",
        status: 200,
        host: null,
        router: null,
        bytes: null,
        referer: null,
        userAgent: null,
        durationMs: null,
        ...over
    };
}

describe("parseHttpLogs", () => {
    it("parses nginx/Apache Combined Log Format", () => {
        const raw =
            '10.0.1.131 - - [21/Jul/2026:12:32:05 +0000] "GET /health HTTP/1.1" 304 0 "-" "Mozilla/5.0 Chrome/145" "-"';
        const [entry] = parseHttpLogs(raw);
        expect(entry).toMatchObject({
            ip: "10.0.1.131",
            method: "GET",
            path: "/health",
            status: 304,
            bytes: 0,
            referer: null,
            userAgent: "Mozilla/5.0 Chrome/145"
        });
        expect(entry!.time).toBe("2026-07-21T12:32:05.000Z");
    });

    it("strips a leading Docker --timestamps token and reuses it when the line has none", () => {
        const raw =
            '2026-07-21T12:32:05.123456789Z 10.0.0.5 - - [-] "POST /api HTTP/2.0" 500 12 "-" "curl/8"';
        const [entry] = parseHttpLogs(raw);
        expect(entry).toMatchObject({ ip: "10.0.0.5", method: "POST", path: "/api", status: 500 });
    });

    it("parses Traefik-style JSON access logs and normalizes fields", () => {
        const raw = JSON.stringify({
            ClientHost: "203.0.113.9",
            RequestMethod: "GET",
            RequestPath: "/",
            RequestHost: "app.example.com",
            DownstreamStatus: 200,
            Duration: 2_500_000,
            "request_User-Agent": "Safari/537",
            StartUTC: "2026-07-21T12:40:00Z"
        });
        const [entry] = parseHttpLogs(raw);
        expect(entry).toMatchObject({
            ip: "203.0.113.9",
            method: "GET",
            path: "/",
            host: "app.example.com",
            status: 200,
            userAgent: "Safari/537",
            durationMs: 2.5,
            time: "2026-07-21T12:40:00.000Z"
        });
    });

    it("drops non-access lines (startup notices, malformed JSON) and keeps only requests", () => {
        const raw = [
            "2026/07/21 12:31:32 [notice] 1#1: start worker process 27",
            '10.0.1.131 - - [21/Jul/2026:12:32:05 +0000] "GET / HTTP/1.1" 200 5 "-" "UA"',
            "{ not valid json",
            '{"msg":"router created","level":"info"}'
        ].join("\n");
        const entries = parseHttpLogs(raw);
        expect(entries).toHaveLength(1);
        expect(entries[0]!.path).toBe("/");
    });

    it("returns nothing for an app that does not log HTTP access", () => {
        expect(parseHttpLogs("")).toEqual([]);
        expect(parseHttpLogs("Listening on :3000\nDB connected")).toEqual([]);
    });

    it("drops the client port from an ip:port address", () => {
        const raw = JSON.stringify({
            ClientAddr: "198.51.100.2:52344",
            method: "GET",
            uri: "/x",
            status: 404
        });
        expect(parseHttpLogs(raw)[0]!.ip).toBe("198.51.100.2");
    });

    it("names the router that answered, and leaves it null when none did", () => {
        const routed = JSON.stringify({
            ClientHost: "203.0.113.9",
            RequestMethod: "GET",
            RequestPath: "/",
            RouterName: "polaris-app-abc@file",
            DownstreamStatus: 200
        });
        expect(parseHttpLogs(routed)[0]!.router).toBe("polaris-app-abc@file");

        const unrouted = JSON.stringify({
            ClientHost: "203.0.113.9",
            RequestMethod: "GET",
            RequestPath: "/",
            RequestHost: "nothing.plr.example.com",
            DownstreamStatus: 404
        });
        expect(parseHttpLogs(unrouted)[0]!.router).toBeNull();
    });

    it("reads the edge's own status when there was no origin to have one", () => {
        // What Traefik writes for a request it answered itself: there is no upstream,
        // so OriginStatus is zero. Reading that as the status loses the 404 that a
        // hostname with nothing behind it is only visible as.
        const raw = JSON.stringify({
            ClientHost: "203.0.113.9",
            RequestMethod: "GET",
            RequestPath: "/",
            RequestHost: "nothing.plr.example.com",
            OriginStatus: 0,
            DownstreamStatus: 404
        });
        expect(parseHttpLogs(raw)[0]!.status).toBe(404);
    });

    it("still prefers the origin's status when there was one", () => {
        const raw = JSON.stringify({
            ClientHost: "203.0.113.9",
            RequestMethod: "GET",
            RequestPath: "/",
            OriginStatus: 500,
            DownstreamStatus: 502
        });
        expect(parseHttpLogs(raw)[0]!.status).toBe(500);
    });
});

describe("bucketHttpMetrics", () => {
    const from = Date.UTC(2026, 0, 1, 0, 0, 0);
    const to = from + 60_000; // one minute

    it("buckets requests, 5xx error rate, mean response time, and throughput", () => {
        const at = (offsetMs: number) => new Date(from + offsetMs).toISOString();
        const entries = [
            entry({ time: at(1_000), status: 200, durationMs: 10, bytes: 1000 }),
            entry({ time: at(2_000), status: 500, durationMs: 30, bytes: 1000 }),
            entry({ time: at(3_000), status: 404, durationMs: null, bytes: 2000 })
        ];
        const [point] = bucketHttpMetrics(entries, from, to, 1);
        expect(point!.requests).toBe(3);
        expect(point!.errorRate).toBeCloseTo(100 / 3); // one 5xx of three
        expect(point!.avgResponseMs).toBe(20); // (10 + 30) / 2, 404 has no duration
        expect(point!.bytesPerSec).toBeCloseTo(4000 / 60); // 4000 bytes over 60s
    });

    it("marks empty buckets with a null error rate and spreads points across the window", () => {
        const points = bucketHttpMetrics(
            [entry({ time: new Date(from + 1_000).toISOString() })],
            from,
            to,
            4
        );
        expect(points).toHaveLength(4);
        expect(points[0]!.requests).toBe(1);
        expect(points[0]!.errorRate).toBe(0);
        expect(points[3]!.requests).toBe(0);
        expect(points[3]!.errorRate).toBeNull();
    });

    it("ignores entries outside the window or without a time, and rejects a bad range", () => {
        const entries = [
            entry({ time: new Date(to + 5_000).toISOString() }),
            entry({ time: null })
        ];
        expect(bucketHttpMetrics(entries, from, to, 1)[0]!.requests).toBe(0);
        expect(bucketHttpMetrics(entries, to, from, 1)).toEqual([]);
    });
});

describe("credentials in a logged address", () => {
    it("keeps the guard's signed tokens out of a parsed Traefik line", () => {
        const raw = JSON.stringify({
            RequestMethod: "GET",
            RequestPath: "/edge/callback?token=eyJhbGciOi.fixture.sig&etoken=v1.fixture-edge-token&next=%2Fdocs",
            RequestHost: "app.example.test",
            DownstreamStatus: 302,
            ClientHost: "198.51.100.7",
            "request_Referer": "https://app.example.test/edge/callback?etoken=v1.fixture-edge-token"
        });
        const [parsed] = parseHttpLogs(raw);
        expect(parsed!.path).toBe("/edge/callback?token=redacted&etoken=redacted&next=%2Fdocs");
        expect(parsed!.referer).toBe("https://app.example.test/edge/callback?etoken=redacted");
        expect(JSON.stringify(parsed)).not.toContain("fixture");
    });

    it("redacts every credential-like parameter, in any case, and keeps the rest", () => {
        const raw =
            '203.0.113.9 - - [21/Jul/2026:12:32:05 +0000] "GET /cb?Code=abc123&STATE=xyz&page=2&access_token=t0k&Sig=s1&key=k&secret=s&password=p&signature=g#top HTTP/1.1" 200 12 "-" "curl/8"';
        const [parsed] = parseHttpLogs(raw);
        expect(parsed!.path).toBe(
            "/cb?Code=redacted&STATE=redacted&page=2&access_token=redacted&Sig=redacted&key=redacted&secret=redacted&password=redacted&signature=redacted#top"
        );
    });

    it("leaves an address with nothing secret in it untouched", () => {
        const [parsed] = parseHttpLogs(
            '203.0.113.9 - - [21/Jul/2026:12:32:05 +0000] "GET /search?q=token&page=2 HTTP/1.1" 200 12 "-" "curl/8"'
        );
        expect(parsed!.path).toBe("/search?q=token&page=2");
    });
});

describe("request headers the edge keeps", () => {
    it("reads language and client hints, with the query string kept in the path", () => {
        const [entry] = parseHttpLogs(
            JSON.stringify({
                ClientHost: "203.0.113.9",
                RequestMethod: "GET",
                RequestPath: "/pricing?utm_source=news&gclid=abc",
                RequestHost: "app.example.com",
                DownstreamStatus: 200,
                "request_Accept-Language": "es-ES,es;q=0.9",
                "request_Sec-Ch-Ua": '"Chromium";v="140", "Not;A=Brand";v="24"',
                "request_Sec-Ch-Ua-Mobile": "?1",
                "request_Sec-Ch-Ua-Platform": '"Android"',
                StartUTC: "2026-07-21T12:40:00Z"
            })
        );
        expect(entry?.path).toBe("/pricing?utm_source=news&gclid=abc");
        expect(entry?.acceptLanguage).toBe("es-ES,es;q=0.9");
        expect(entry?.clientHints).toMatchObject({ mobile: "?1", platform: "\"Android\"" });
        expect(entry?.clientHints?.brands).toContain("Chromium");
    });

    it("reads how the request was made and what answered it", () => {
        const [entry] = parseHttpLogs(
            JSON.stringify({
                ClientHost: "203.0.113.9",
                RequestMethod: "GET",
                RequestPath: "/tasks/t/abc?_rsc=1x2y",
                DownstreamStatus: 200,
                "request_Sec-Fetch-Dest": "empty",
                "request_Sec-Fetch-Mode": "cors",
                "request_Rsc": "1",
                "request_Next-Router-Prefetch": "1",
                "request_Accept": "*/*",
                "downstream_Content-Type": "text/x-component",
                StartUTC: "2026-07-21T12:40:00Z"
            })
        );
        expect(entry?.fetch).toEqual({
            "sec-fetch-dest": "empty",
            "sec-fetch-mode": "cors",
            rsc: "1",
            "next-router-prefetch": "1",
            accept: "*/*",
            "content-type": "text/x-component"
        });
    });

    it("leaves them out when the edge dropped the headers", () => {
        const [entry] = parseHttpLogs(
            JSON.stringify({ ClientHost: "203.0.113.9", RequestMethod: "GET", RequestPath: "/", DownstreamStatus: 200, StartUTC: "2026-07-21T12:40:00Z" })
        );
        expect(entry?.acceptLanguage ?? null).toBeNull();
        expect(entry?.clientHints ?? null).toBeNull();
    });
});
