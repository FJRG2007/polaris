/** Every outside name the dashboard looks up is noted, and one that was cut off
 *  is refused before anything is sent. */

import { promisify } from "node:util";
import { purposeOf } from "@/lib/outbound/known";
import { beforeEach, expect, it, vi } from "vitest";
import { cutOff, returnSeen, takeSeen } from "@/lib/outbound/gate";
import {
    createOutboundLookup,
    gated,
    offlineError,
    offlineFor
} from "@/lib/offline/outbound-lookup";

const resolve = vi.fn((_: string, __: unknown, done: (error: null, found: unknown[]) => void) =>
    done(null, [{ address: "203.0.113.7", family: 4 }])
);
const lookup = gated(createOutboundLookup({ resolve: resolve as never }).lookup);
const ask = (name: string) =>
    new Promise((done) =>
        lookup(name, {}, (error: Error | null, address: string) => done(error ?? address))
    );
const names = () => [...takeSeen().keys()];

beforeEach(() => {
    cutOff([]);
    takeSeen();
    resolve.mockClear();
});

it("notes outside names under one spelling, and nothing on this network", async () => {
    await ask("Api.Example.test.");
    await ask("api.example.test");
    await promisify(lookup as never)("api.example.test" as never);
    for (const local of ["localhost", "db", "nas.local", "192.0.2.4"]) await ask(local);
    expect(names()).toEqual(["api.example.test"]);
    expect(names()).toEqual([]);
});

it("refuses a name that was cut off, without looking it up or noting it", async () => {
    cutOff(["api.example.test"]);
    expect(await ask("API.example.test")).toMatchObject({ code: "ECONNREFUSED" });
    await expect(promisify(lookup as never)("api.example.test" as never)).rejects.toThrow(/cut off/);
    expect(offlineFor("api.example.test")).toBe(true);
    expect(offlineError("api.example.test").message).toMatch(/cut off/);
    expect(resolve).not.toHaveBeenCalled();
    expect(await ask("other.example.test")).toBe("203.0.113.7");
    expect(names()).toEqual(["other.example.test"]);
    cutOff([]);
    expect(await ask("api.example.test")).toBe("203.0.113.7");
});

it("keeps names that could not be written", async () => {
    await ask("a.example.test");
    const taken = takeSeen();
    await ask("b.example.test");
    returnSeen(taken);
    expect(names().sort()).toEqual(["a.example.test", "b.example.test"]);
});

it("says what a name is for, and never for one that only looks like it", () => {
    expect(purposeOf("api.github.com")).toBe("updates");
    expect(purposeOf("raw.githubusercontent.com")).toBe("updates");
    expect(purposeOf("api.pwnedpasswords.com")).toBe("passwords");
    expect(purposeOf("notgithub.com")).toBeNull();
    expect(purposeOf("github.com.example.test")).toBeNull();
});
