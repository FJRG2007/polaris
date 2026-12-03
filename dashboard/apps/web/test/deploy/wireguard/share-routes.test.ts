/**
 * The edge file for port shares: every router ranked explicitly, under the
 * dashboard's hostnames, and each share's access enforced by the edge itself.
 */

import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import {
    SHARE_ROUTE_PRIORITY,
    renderShareRoutes,
    shareRouterName,
    shareUpstream
} from "@/lib/deploy/wireguard/share-routes";

const CONTEXT = {
    dashboardOrigin: "http://web:3000",
    guardOrigin: "http://polaris-edge-guard:8080",
    loginUrl: "https://polaris.example.com",
    loginKeys: ["fixture-key"]
};
const A = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const B = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a6c";
const C = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a7d";

type Doc = {
    http: {
        routers?: Record<string, { rule: string; priority: number; middlewares?: string[]; entryPoints: string[] }>;
        middlewares: Record<string, Record<string, Record<string, unknown>>>;
        services?: Record<string, { loadBalancer: { servers: { url: string }[] } }>;
    };
};

describe("renderShareRoutes", () => {
    it("is valid YAML with only the redirect when nothing is shared", () => {
        const doc = parse(renderShareRoutes([], CONTEXT)) as Doc;
        expect(doc.http.routers).toBeUndefined();
        expect(Object.keys(doc.http.middlewares)).toEqual(["polaris-share-https"]);
    });

    it("ranks every router explicitly, below the dashboard's hostnames", () => {
        const doc = parse(
            renderShareRoutes(
                [
                    { id: A, hostname: "demo.plr.example.com", access: "public" },
                    { id: B, hostname: "secret.plr.example.com", access: "password" },
                    { id: C, hostname: "team.plr.example.com", access: "org" }
                ],
                CONTEXT
            )
        ) as Doc;
        const routers = Object.values(doc.http.routers ?? {});
        expect(routers).toHaveLength(6);
        for (const router of routers) expect(router.priority).toBe(SHARE_ROUTE_PRIORITY);
        expect(SHARE_ROUTE_PRIORITY).toBeLessThan(50);
        expect(SHARE_ROUTE_PRIORITY).toBeGreaterThan(10);
    });

    it("puts the password gate and the sign-in guard in front of the right shares", () => {
        const doc = parse(
            renderShareRoutes(
                [
                    { id: A, hostname: "demo.plr.example.com", access: "public" },
                    { id: B, hostname: "secret.plr.example.com", access: "password" },
                    { id: C, hostname: "team.plr.example.com", access: "org" }
                ],
                CONTEXT
            )
        ) as Doc;
        const routers = doc.http.routers!;
        expect(routers[shareRouterName(A)]!.middlewares).toBeUndefined();
        expect(routers[shareRouterName(B)]!.middlewares).toEqual([`${shareRouterName(B)}-gate`]);
        expect(doc.http.middlewares[`${shareRouterName(B)}-gate`]!.forwardAuth).toEqual({
            address: `http://web:3000/api/shares/gate/${B}`
        });
        expect(routers[shareRouterName(C)]!.middlewares).toEqual([
            `${shareRouterName(C)}-ctx`,
            "polaris-share-guard"
        ]);
        expect(doc.http.middlewares["polaris-share-guard"]!.forwardAuth).toEqual({
            address: "http://polaris-edge-guard:8080/authz"
        });
        // Plain HTTP only redirects; it never reaches the share.
        expect(routers[`${shareRouterName(B)}-http`]!.middlewares).toEqual(["polaris-share-https"]);
        expect(doc.http.services![shareRouterName(A)]!.loadBalancer.servers[0]!.url).toBe(shareUpstream(A));
    });

    it("names nothing the deployed apps' file also defines", () => {
        const text = renderShareRoutes([{ id: C, hostname: "team.plr.example.com", access: "org" }], CONTEXT);
        expect(text).not.toContain("polaris-waf-guard");
        expect(text).not.toContain("polaris-wg-");
    });

    it("leaves out a hostname that could not be routed", () => {
        const text = renderShareRoutes([{ id: A, hostname: "bad host`)||Host(`x", access: "public" }], CONTEXT);
        expect((parse(text) as Doc).http.routers).toBeUndefined();
    });
});
