/**
 * Tuya: a cloud project whose plan ran out, and the moment it is extended.
 *
 * BUG-0272. An owner extended the IoT Core trial and Places went on saying
 * the plan had run out. The refusal is told apart from the others by Tuya's
 * code (developer.tuya.com/en/docs/iot/error-code), and the token Places holds
 * for two hours was the one fetched while the plan was lapsed - so these hold
 * the codes to their meaning, and a lapsed answer to letting that token go,
 * with Tuya's own answers as fixtures.
 *
 * No network. `fetch` is replaced.
 */

import { placesCatalogs } from "@polaris-app/places/messages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { placesRefusalText } from "@polaris-app/places/src/lib/refusal-text";
import * as registry from "@polaris-app/places/src/lib/device-connections";
import {
    TUYA_LAPSED,
    TUYA_LAPSED_BEFORE,
    TUYA_LAPSED_EXTEND,
    listTuyaDevices,
    tuyaCommand,
    tuyaFailure
} from "@polaris-app/places/src/lib/integrations/tuya-api";

/** Tuya's answers, as their API returns them. */
const PLAN_EXPIRED = {
    success: false,
    code: 28841002,
    msg: "No permissions. Your subscription to cloud development plan has expired.",
    t: 1764720000000
};
const TRIAL_QUOTA = {
    success: false,
    code: 28841004,
    msg: "Trial Edition quota is exhausted",
    t: 1764720000000
};
const NOT_AUTHORIZED = {
    success: false,
    code: 28841105,
    msg: "No permissions. This project is not authorized to call this API.",
    t: 1764720000000
};
const TOKEN_EXPIRED = { success: false, code: 1010, msg: "token is expired", t: 1764720000000 };
const PERMISSION_DENY = { success: false, code: 1106, msg: "permission deny", t: 1764720000000 };

let account = 0;
function credentials() {
    account += 1;
    return { accessId: `lapsed-id-${account}`, accessSecret: "secret-secret", region: "eu" };
}

function json(body: unknown): Response {
    return new Response(JSON.stringify(body), { status: 200 });
}

describe("what a refusal from Tuya is", () => {
    it("reads an expired plan and a spent trial as lapsed", () => {
        expect(tuyaFailure(PLAN_EXPIRED).kind).toBe("lapsed");
        expect(tuyaFailure(TRIAL_QUOTA).kind).toBe("lapsed");
        expect(tuyaFailure(PLAN_EXPIRED).message).toBe(TUYA_LAPSED);
    });

    it("reads their expired-plan sentence as lapsed under a code it does not know", () => {
        expect(tuyaFailure({ ...PLAN_EXPIRED, code: 28849999 }).kind).toBe("lapsed");
    });

    it("does not call an API the project never subscribed to a lapsed plan", () => {
        // "Project is not authorized to use this API": a service to add in
        // their console, not a trial to extend.
        const failure = tuyaFailure(NOT_AUTHORIZED);
        expect(failure.kind).toBe("refused");
        expect(failure.message).toContain("not authorized to call this API");
    });

    it("reads a refused or expired token as the keys", () => {
        expect(tuyaFailure(TOKEN_EXPIRED).kind).toBe("unauthorized");
        expect(tuyaFailure(PERMISSION_DENY).kind).toBe("unauthorized");
    });

    it("leaves anything else a refused request", () => {
        expect(tuyaFailure({ code: 2008, msg: "command or value not support" }).kind).toBe(
            "refused"
        );
        expect(tuyaFailure({}).message).toBe("Tuya refused the request.");
    });
});

describe("a plan extended at Tuya", () => {
    let tokens = 0;
    /** Tuya answering for a project whose trial is lapsed until `extended`,
     *  and holding the lapse against the token that was fetched under it. */
    let extended = false;
    let lapsedToken: string | null = null;

    beforeEach(() => {
        tokens = 0;
        extended = false;
        lapsedToken = null;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const headers = init.headers as Record<string, string>;
            if (String(url).includes("/v1.0/token")) {
                tokens += 1;
                const token = `token-${tokens}`;
                if (!extended) lapsedToken = token;
                return json({ success: true, result: { access_token: token, expire_time: 7200 } });
            }
            if (!extended || headers.access_token === lapsedToken) return json(PLAN_EXPIRED);
            if (String(url).includes("/commands")) return json({ success: true, result: true });
            return json({ success: true, result: { devices: [], has_more: false } });
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("is noticed by the next read, on a fresh token", async () => {
        const keys = credentials();
        await expect(listTuyaDevices(keys)).rejects.toMatchObject({ kind: "lapsed" });
        extended = true;
        await expect(listTuyaDevices(keys)).resolves.toEqual([]);
        expect(tokens).toBe(2);
    });

    it("is noticed by the next command, on a fresh token", async () => {
        const keys = credentials();
        await expect(
            tuyaCommand(keys, "plug-1", [{ code: "switch_1", value: true }])
        ).rejects.toMatchObject({ kind: "lapsed" });
        extended = true;
        await expect(
            tuyaCommand(keys, "plug-1", [{ code: "switch_1", value: true }])
        ).resolves.toBeUndefined();
    });

    it("keeps the token while the plan works", async () => {
        const keys = credentials();
        extended = true;
        await listTuyaDevices(keys);
        await listTuyaDevices(keys);
        expect(tokens).toBe(1);
    });
});

describe("what the screen says about it", () => {
    const es = placesCatalogs.translator("es-ES", "places");
    const en = placesCatalogs.translator("en-US", "places");

    it("names no length for the trial, in either language", () => {
        for (const sentence of [en("refusals.tuyaLapsed"), es("refusals.tuyaLapsed")]) {
            expect(sentence).not.toMatch(/month|mes/i);
        }
        expect(TUYA_LAPSED).not.toMatch(/month/i);
    });

    it("says it in English as it is thrown", () => {
        expect(en("refusals.tuyaLapsed")).toBe(TUYA_LAPSED);
    });

    it("still translates the sentence stored before it changed", () => {
        expect(placesRefusalText(es, TUYA_LAPSED_BEFORE)).toBe(es("refusals.tuyaLapsed"));
        expect(placesRefusalText(es, TUYA_LAPSED_EXTEND)).toBe(es("refusals.tuyaLapsed"));
        expect(placesRefusalText(es, TUYA_LAPSED)).toBe(es("refusals.tuyaLapsed"));
    });

    it("leads with the switch to the app sign-in, not with extending the trial", () => {
        for (const sentence of [en("refusals.tuyaLapsed"), es("refusals.tuyaLapsed")]) {
            expect(sentence).toContain("Smart Life");
            expect(sentence).not.toMatch(/Extend Trial Period/);
        }
    });
});

describe("which Tuya way in is offered", () => {
    it("starts on the app sign-in and marks the developer project as advanced", () => {
        expect(registry.recommendedConnection("Tuya")?.id).toBe("tuya-app");
        expect(registry.deviceConnection("tuya-app")?.advanced).not.toBe(true);
        expect(registry.deviceConnection("tuya-cloud")?.advanced).toBe(true);
        expect(registry.connectionsOfBrand("Tuya").map((way) => way.id)).toEqual([
            "tuya-app",
            "tuya-cloud"
        ]);
    });
});
