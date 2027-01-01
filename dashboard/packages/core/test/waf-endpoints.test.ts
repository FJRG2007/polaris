/** Which address a request asks for, and which addresses a service's traffic shows. */

import { describe, expect, it } from "vitest";
import {
    compileEndpoints,
    isEndpointPath,
    suggestEndpoints,
    wafEndpointSchema,
    type WafEndpoint
} from "../src/waf-endpoints.js";

const at = (path: string, methods: WafEndpoint["methods"] = [], label = ""): WafEndpoint =>
    wafEndpointSchema.parse({ path, methods, label });

describe("an address as it is written", () => {
    it.each(["/", "/orders", "/orders/{id}", "/files/*", "/*", "/a/{b}/c", "/caf%C3%A9", "/@user/x.y"])(
        "takes %s",
        (path) => expect(isEndpointPath(path)).toBe(true)
    );

    it.each(["", "orders", "/a?b=1", "/a#b", "/a/*/b", "/a b", "/{}", "/x{id}", "/a//b", "/a/../b", "/%zz", "/a%2fb"])(
        "refuses %s",
        (path) => expect(isEndpointPath(path)).toBe(false)
    );

    it("is the same with a slash at the end", () => {
        expect(at("/orders/").path).toBe("/orders");
        expect(at("/").path).toBe("/");
    });
});

describe("matching a request", () => {
    const index = compileEndpoints([
        at("/"),
        at("/orders", ["GET", "POST"], "orders"),
        at("/orders/{id}", ["GET"], "one order"),
        at("/orders/export", ["GET"], "export"),
        at("/files/*", ["GET"], "files"),
        at("/caf%C3%A9")
    ]);
    const known = (path: string, method = "GET") => index.match(method, path).known;

    it("finds the closest one", () => {
        expect(index.match("GET", "/orders/export").label).toBe("export");
        expect(index.match("GET", "/orders/7").label).toBe("one order");
        expect(index.match("GET", "/files/a/b/c").label).toBe("files");
        expect(known("/files")).toBe(true);
        expect(known("/orders/")).toBe(true);
        expect(known("/caf\u00e9")).toBe(true);
    });

    it("falls back to a wider one when the closest does not take the method", () => {
        const both = compileEndpoints([at("/a/b", ["GET"], "near"), at("/a/*", ["POST"], "far")]);
        expect(both.match("POST", "/a/b")).toEqual({ known: true, label: "far" });
    });

    it("answers for the methods each one takes", () => {
        expect(known("/orders", "HEAD")).toBe(true);
        expect(known("/orders", "OPTIONS")).toBe(true);
        expect(known("/orders", "DELETE")).toBe(false);
        expect(known("/orders/7", "POST")).toBe(false);
    });

    it("knows nothing about the rest, nor about a path that means two things", () => {
        for (const path of [
            "/admin",
            "/orders/7/items",
            "/Orders",
            "/orders/..%2fadmin",
            "/orders/%2e%2e",
            "/files/..%5cadmin",
            "/files//x",
            "/orders/%zz",
            "/orders/a%00"
        ])
            expect(known(path), path).toBe(false);
        expect(index.match("GET", null).known).toBe(false);
    });
});

describe("addresses from traffic", () => {
    const ok = (path: string, method = "GET", status = 200) => ({ path, method, status });

    it("writes ids as a changing part, and adds up what asked for it", () => {
        expect(
            suggestEndpoints([
                ok("/orders/1?x=1"),
                ok("/orders/2"),
                ok("/orders/3", "DELETE", 204),
                ok("/u/3f0e8a52-6f5a-4c9d-8a11-0a1b2c3d4e5f"),
                ok("/")
            ])
        ).toEqual([
            { path: "/orders/{id}", methods: ["GET", "DELETE"], requests: 3 },
            { path: "/", methods: ["GET"], requests: 1 },
            { path: "/u/{id}", methods: ["GET"], requests: 1 }
        ]);
    });

    it("leaves out what failed, what every site is asked for, and what is listed", () => {
        expect(
            suggestEndpoints(
                [
                    ok("/wp-login.php", "GET", 404),
                    ok("/boom", "GET", 500),
                    ok("/robots.txt"),
                    ok("/.well-known/acme-challenge/x"),
                    ok("/orders/7"),
                    ok("/orders/7", "PUT"),
                    ok("/x", "PROPFIND")
                ],
                [at("/orders/{id}", ["GET"])]
            )
        ).toEqual([{ path: "/orders/{id}", methods: ["PUT"], requests: 1 }]);
    });

    it("gives the folder of the files a page loads, whose names change", () => {
        expect(
            suggestEndpoints([ok("/_next/static/chunks/a1.js"), ok("/_next/static/css/b2.css"), ok("/logo.svg")])
        ).toEqual([
            { path: "/_next/static/*", methods: ["GET"], requests: 2 },
            { path: "/logo.svg", methods: ["GET"], requests: 1 }
        ]);
    });

    it("sees a changing part in many names, but never at the root", () => {
        const names = Array.from({ length: 40 }, (_, index) => `item-${String.fromCharCode(97 + (index % 26))}${index}`);
        expect(suggestEndpoints(names.map((name) => ok(`/products/${name}/reviews`)))).toEqual([
            { path: "/products/{name}/reviews", methods: ["GET"], requests: 40 }
        ]);
        expect(suggestEndpoints(names.map((name) => ok(`/${name}`)))).toHaveLength(40);
    });

    it("only gives addresses the list accepts, which then know the traffic they came from", () => {
        const seen = [ok("/a%20b/c"), ok("/{x}/y"), ok("/caf%C3%A9"), ok("/a*b"), ok("/100%25/x")];
        const found = suggestEndpoints(seen).map(({ path, methods }) => at(path, methods));
        const index = compileEndpoints(found);
        for (const { path } of seen) expect(index.match("GET", path).known, path).toBe(true);
    });

    it("reads a long log quickly", () => {
        const seen = Array.from({ length: 20_000 }, (_, index) => ok(`/a/${index % 300}x/${index}/z`));
        const from = performance.now();
        suggestEndpoints(seen);
        expect(performance.now() - from).toBeLessThan(2_000);
    });
});
