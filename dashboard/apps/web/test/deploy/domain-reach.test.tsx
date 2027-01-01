// @vitest-environment jsdom

/** Opening a domain from outside: what is asked, of whom, and what is said. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const found = vi.hoisted(() => ({
    addresses: [] as string[],
    host: null as { id: string; name: string; ownerId: string } | null,
    answer: null as { verdict: "up" | "down"; status: number | null; ms: number | null } | null,
    kind: "local",
    asked: [] as unknown[][]
}));
vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        domain: {
            findFirst: async () => ({
                hostname: "app.example.com",
                certResolver: "le",
                certPem: null,
                application: { target: { kind: found.kind } }
            })
        }
    }
}));
vi.mock("node:dns/promises", async (original) => {
    const dns = {
        ...(await original<object>()),
        resolve4: async () => found.addresses,
        resolve6: async () => [],
        resolveCname: async () => []
    };
    return { ...dns, default: dns };
});
vi.mock("@/lib/outside-probe", () => ({
    outsideMachine: async () => found.host,
    webFrom: async (...input: unknown[]) => {
        found.asked.push(input);
        return found.answer;
    }
}));
vi.mock("@/lib/domain-health-probe", () => ({
    checkDomain: async () => ({ status: "up", code: 200, latencyMs: 7, detail: null })
}));
vi.mock("@/lib/deploy/runtime", () => ({ getPorts: vi.fn() }));
vi.mock("@/lib/deploy/releases", () => ({ currentReleaseRef: vi.fn() }));
vi.mock("@/lib/domain-service", () => ({ getPublicIp: vi.fn() }));
vi.mock("@/lib/domain-zones", () => ({ listDeployZones: vi.fn() }));
vi.mock("@/lib/serving-address", () => ({}));
vi.mock("@/lib/deploy-service", () => ({}));
const domainReachAction = vi.fn();
vi.mock("@/app/(app)/apps/deploy/public-networking-actions", () => ({ domainReachAction }));
vi.mock("@/app/(app)/apps/deploy/actions", () => ({}));

const { domainReach } = await import("@/lib/deploy/public-networking");
const { DomainReachCheck } = await import("@/app/(app)/apps/deploy/public-networking");

beforeEach(() => {
    found.addresses = ["1.1.1.1"];
    found.host = { id: "h", name: "vps", ownerId: "o" };
    found.answer = { verdict: "up", status: 200, ms: 40 };
    found.kind = "local";
    found.asked.length = 0;
});
afterEach(cleanup);

const verdict = async () => (await domainReach("d", "o")).verdict;

it("asks another server for the name at the address it has", async () => {
    expect(await domainReach("d", "o")).toEqual({
        verdict: "reached",
        address: "1.1.1.1",
        status: 200,
        ms: 40
    });
    expect(found.asked[0]!.slice(1, 3)).toEqual(["1.1.1.1", "https://app.example.com/"]);
    found.answer = { verdict: "up", status: 522, ms: 40 };
    expect(await verdict()).toBe("failing");
    found.answer = { verdict: "down", status: null, ms: null };
    expect(await verdict()).toBe("closed");
});

it("says why it could not tell", async () => {
    found.answer = null;
    expect(await verdict()).toBe("unclear");
    found.host = null;
    expect(await verdict()).toBe("noServer");
    // A service on another server is outside from here.
    found.kind = "ssh";
    expect(await verdict()).toBe("reached");
    found.addresses = ["192.168.1.4"];
    expect(await verdict()).toBe("private");
    found.addresses = [];
    expect(await verdict()).toBe("unresolved");
});

it("shows what it found, and keeps nothing from a check that failed", async () => {
    render(<DomainReachCheck domainId="d" hostname="app.example.com" />, {
        wrapper: MessagesWrapper
    });
    const button = screen.getByRole("button", { name: "Check app.example.com from outside" });
    domainReachAction.mockResolvedValueOnce({
        reach: { verdict: "closed", address: "1.1.1.1", status: null, ms: null }
    });
    fireEvent.click(button);
    expect(await screen.findByText(/Nothing answers at 1\.1\.1\.1/)).toBeTruthy();
    domainReachAction.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(button);
    expect(await screen.findByText("Could not check. Try again.")).toBeTruthy();
    expect(screen.queryByText(/Nothing answers/)).toBeNull();
});
