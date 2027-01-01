/** How long the edge waits for a service, and how long a new version may take to start. */

import { describe, expect, it } from "vitest";
import { appEdgeConfigSchema } from "@polaris/core";
import { renderDynamicConfig, type AppRoute } from "@/lib/deploy/router";

const route = (answerSeconds: number | null, more: Partial<AppRoute> = {}): AppRoute =>
    ({
        id: "a",
        hostname: "app.example.test",
        dialHost: "polaris-app",
        dialPort: 3000,
        edge: appEdgeConfigSchema.parse({ balancing: { answerSeconds } }),
        ...more
    }) as AppRoute;

describe("a service's time to answer", () => {
    it("is not limited until somebody sets it", () => {
        const yaml = renderDynamicConfig([route(null)]);
        expect(yaml).not.toContain("serversTransport");
        expect(yaml).not.toContain("forwardingTimeouts");
    });

    it("is one transport for every service that asks for the same", () => {
        const yaml = renderDynamicConfig([route(30), route(30, { id: "b", hostname: "b.example.test" })]);
        expect(yaml.match(/responseHeaderTimeout: 30s/g)).toHaveLength(1);
        expect(yaml.match(/serversTransport: polaris-answer-30s/g)).toHaveLength(2);
        expect(yaml).toContain("insecureSkipVerify: false");
    });

    it("covers every copy, the canary, and keeps how an origin's certificate is checked", () => {
        const copies = renderDynamicConfig([route(5, { dialHosts: ["one", "two"] })]);
        expect(copies).toMatch(/http:\/\/two:3000"\n {8}serversTransport: polaris-answer-5s/);
        const canary = renderDynamicConfig([route(5, { canary: { percent: 10, upstream: "http://next:3000" } } as Partial<AppRoute>)]);
        expect(canary.match(/serversTransport: polaris-answer-5s/g)).toHaveLength(2);
        const site = renderDynamicConfig([route(5, { origin: { scheme: "https", verify: false, minTls: "1.2" } })]);
        expect(site).toMatch(/polaris-site-full-answer-5s:\n {6}insecureSkipVerify: true\n {6}forwardingTimeouts:/);
    });

    it("refuses a limit nothing could meet", () => {
        for (const answerSeconds of [0, 3601, 1.5]) expect(appEdgeConfigSchema.safeParse({ balancing: { answerSeconds } }).success).toBe(false);
        expect(appEdgeConfigSchema.safeParse({ balancing: { startSeconds: 5 } }).success).toBe(false);
    });
});
