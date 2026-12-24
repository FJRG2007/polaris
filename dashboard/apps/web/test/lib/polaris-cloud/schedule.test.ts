import { describe, expect, it } from "vitest";
import {
    BACKOFF_BASE_MS,
    BACKOFF_CAP_MS,
    CERT_RENEW_BEFORE_MS,
    KEEPALIVE_CEILING_SECONDS,
    KEEPALIVE_FLOOR_SECONDS,
    backoffMs,
    certificateDue,
    certificateRetryAt,
    heartbeatReason,
    keepAliveDelayMs
} from "@/lib/polaris-cloud/schedule";

const NOW = 1_800_000_000_000;

describe("keep-alive", () => {
    it("is never more often than the floor, whatever the service asks", () => {
        expect(keepAliveDelayMs(60, 0)).toBeGreaterThanOrEqual(KEEPALIVE_FLOOR_SECONDS * 1000 * 0.9);
        expect(keepAliveDelayMs(300, 0.5)).toBe(KEEPALIVE_FLOOR_SECONDS * 1000);
    });

    it("never drifts past the ceiling", () => {
        expect(keepAliveDelayMs(7 * 24 * 3600, 0.999)).toBeLessThanOrEqual(KEEPALIVE_CEILING_SECONDS * 1000 * 1.1);
    });

    it("jitters within ten percent either way", () => {
        const low = keepAliveDelayMs(3600, 0);
        const high = keepAliveDelayMs(3600, 0.999_999);
        expect(low).toBe(3600 * 1000 * 0.9);
        expect(high).toBeGreaterThan(3600 * 1000 * 1.09);
        expect(high).toBeLessThanOrEqual(3600 * 1000 * 1.1);
    });

    it("survives a nonsense interval", () => {
        expect(keepAliveDelayMs(Number.NaN, Number.NaN)).toBe(KEEPALIVE_FLOOR_SECONDS * 1000);
    });
});

describe("backoff", () => {
    it("doubles and caps, never coming back immediately", () => {
        expect(backoffMs(1, 0)).toBe(BACKOFF_BASE_MS / 2);
        expect(backoffMs(1, 0.999_999)).toBeLessThanOrEqual(BACKOFF_BASE_MS);
        expect(backoffMs(3, 0.999_999)).toBeLessThanOrEqual(BACKOFF_BASE_MS * 4);
        expect(backoffMs(3, 0)).toBe(BACKOFF_BASE_MS * 2);
        expect(backoffMs(1000, 0.999_999)).toBeLessThanOrEqual(BACKOFF_CAP_MS);
        expect(backoffMs(1000, 0)).toBe(BACKOFF_CAP_MS / 2);
    });

    it("treats zero or negative failures as the first", () => {
        expect(backoffMs(0, 0)).toBe(backoffMs(1, 0));
        expect(backoffMs(-5, 0)).toBe(backoffMs(1, 0));
    });
});

describe("heartbeatReason", () => {
    const base = {
        now: NOW,
        lastHeartbeatAt: NOW - 60_000,
        nextHeartbeatAt: NOW + 600_000,
        retryAt: null,
        publishedIpv4: "203.0.113.7",
        observedIpv4: "203.0.113.7"
    };

    it("sends the first one straight away", () => {
        expect(heartbeatReason({ ...base, lastHeartbeatAt: null })).toBe("first");
    });

    it("pushes as soon as the address moved", () => {
        expect(heartbeatReason({ ...base, observedIpv4: "198.51.100.4" })).toBe("address");
    });

    it("stays quiet while the address holds and nothing is due", () => {
        expect(heartbeatReason(base)).toBeNull();
    });

    it("does not read a failed probe as a change", () => {
        expect(heartbeatReason({ ...base, observedIpv4: null })).toBeNull();
    });

    it("keeps alive when due", () => {
        expect(heartbeatReason({ ...base, nextHeartbeatAt: NOW })).toBe("due");
    });

    it("waits out a backoff, even for an address change", () => {
        expect(heartbeatReason({ ...base, retryAt: NOW + 1, observedIpv4: "198.51.100.4" })).toBeNull();
        expect(heartbeatReason({ ...base, retryAt: NOW, observedIpv4: "198.51.100.4" })).toBe("address");
    });
});

describe("certificateDue", () => {
    it("orders when there is no certificate", () => {
        expect(certificateDue({ now: NOW, expiresAt: null, retryAt: null })).toBe(true);
    });

    it("leaves a current certificate alone", () => {
        expect(certificateDue({ now: NOW, expiresAt: NOW + CERT_RENEW_BEFORE_MS + 1, retryAt: null })).toBe(false);
    });

    it("renews inside the window", () => {
        expect(certificateDue({ now: NOW, expiresAt: NOW + CERT_RENEW_BEFORE_MS - 1, retryAt: null })).toBe(true);
    });

    it("waits out a failed order's backoff", () => {
        const retryAt = certificateRetryAt(NOW, 1, 0);
        expect(retryAt).toBeGreaterThanOrEqual(NOW + 30 * 60_000);
        expect(certificateDue({ now: NOW + 1, expiresAt: null, retryAt })).toBe(false);
        expect(certificateDue({ now: retryAt, expiresAt: null, retryAt })).toBe(true);
    });

    it("backs off for at most a day", () => {
        expect(certificateRetryAt(NOW, 50, 0.999_999) - NOW).toBeLessThanOrEqual(24 * 60 * 60_000);
    });
});
