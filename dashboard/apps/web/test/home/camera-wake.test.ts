/**
 * A battery camera is asleep when it is opened, so its first connections fail
 * and then one succeeds. What is pinned here is that the failures inside the
 * wake window are waited out and never worded as errors, and that past the
 * window the sentence says asleep or out of reach.
 */

import { describe, expect, it } from "vitest";
import {
    WAKE_RETRY_MS,
    WAKE_WINDOW_MS,
    stillWaking,
    untilTrue,
    untilWoken,
    wakeState
} from "@polaris-app/places/src/lib/camera-wake";
import {
    BATTERY_ASLEEP,
    explainRelayFailure
} from "@polaris-app/places/src/lib/relay-failure";

const NO_ROUTE = 'ERR > error="dial tcp 10.0.1.150:8800: connect: no route to host"';

/** A clock that only moves when the test sleeps. */
function fakeTime() {
    let now = 0;
    return { clock: () => now, pause: async (ms: number) => void (now += ms) };
}

describe("the wake window on a battery camera", () => {
    it("says waking, not failed, while the first attempts are failing", () => {
        const state = wakeState({ battery: true, playing: false, drawn: false, windowOver: false });
        expect(state).toBe("waking");
    });

    it("says asleep once the window closed without a picture", () => {
        const state = wakeState({ battery: true, playing: false, drawn: false, windowOver: true });
        expect(state).toBe("asleep");
    });

    it("says nothing once a picture or the video is there", () => {
        expect(wakeState({ battery: true, playing: true, drawn: false, windowOver: true })).toBeNull();
        expect(wakeState({ battery: true, playing: false, drawn: true, windowOver: false })).toBeNull();
    });

    it("never applies to a camera on a wire", () => {
        expect(wakeState({ battery: false, playing: false, drawn: false, windowOver: false })).toBeNull();
    });

    it("is about twenty seconds", () => {
        expect(WAKE_WINDOW_MS).toBe(20_000);
    });
});

describe("how the relay's silence is worded", () => {
    it("reads no route to host as asleep or out of reach on a battery camera", () => {
        const said = explainRelayFailure(NO_ROUTE, { battery: true }) ?? "";
        expect(said).toBe(BATTERY_ASLEEP);
        expect(said).toContain("asleep or out of reach");
        expect(said).not.toContain("stopped answering");
    });

    it("keeps the network wording for a camera on a wire", () => {
        expect(explainRelayFailure(NO_ROUTE)).toContain("stopped answering");
    });

    it("leaves a refusal alone on a battery camera", () => {
        const said = explainRelayFailure('ERR > error="401 Unauthorized"', { battery: true });
        expect(said).toContain("refused the password");
    });
});

describe("error, then success", () => {
    it("asks again after no route to host and answers the frame that follows", async () => {
        const time = fakeTime();
        const answers = [
            { reason: BATTERY_ASLEEP },
            { reason: "dial tcp 10.0.1.150:8800: connect: no route to host" },
            { frame: Buffer.from("jpeg") }
        ];
        let asked = 0;
        const answer = await untilWoken(async () => answers[asked++]!, time.clock, time.pause);
        expect(asked).toBe(3);
        expect("frame" in answer).toBe(true);
        expect(time.clock()).toBe(2 * WAKE_RETRY_MS);
    });

    it("answers the sentence, after the window, for a camera that never woke", async () => {
        const time = fakeTime();
        let asked = 0;
        const answer = await untilWoken(
            async () => (asked++, { reason: BATTERY_ASLEEP }),
            time.clock,
            time.pause
        );
        expect("reason" in answer && answer.reason).toBe(BATTERY_ASLEEP);
        expect(time.clock()).toBeLessThanOrEqual(WAKE_WINDOW_MS);
        expect(asked).toBeGreaterThan(5);
    });

    it("does not wait on a refusal, which waiting cannot fix", async () => {
        const time = fakeTime();
        let asked = 0;
        await untilWoken(
            async () => (asked++, { reason: "The camera refused the password." }),
            time.clock,
            time.pause
        );
        expect(asked).toBe(1);
        expect(stillWaking("The camera refused the password.")).toBe(false);
    });

    it("waits for a port that opens after a few refusals", async () => {
        const time = fakeTime();
        let asked = 0;
        const open = await untilTrue(async () => ++asked >= 4, time.clock, time.pause);
        expect(open).toBe(true);
        expect(asked).toBe(4);
    });

    it("gives up on a port that never opens, inside the window", async () => {
        const time = fakeTime();
        const open = await untilTrue(async () => false, time.clock, time.pause);
        expect(open).toBe(false);
        expect(time.clock()).toBeLessThanOrEqual(WAKE_WINDOW_MS);
    });
});
