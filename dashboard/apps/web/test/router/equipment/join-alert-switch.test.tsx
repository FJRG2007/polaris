// @vitest-environment jsdom

/**
 * The new-device alert switch: on by default for a trusted network, off for a
 * guest/IoT one, until somebody chooses - and a refused change goes back to
 * what it was before, with the error shown next to the switch.
 */

import { useState } from "react";
import { MessagesWrapper } from "../../setup/i18n";
import type { VpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const actions = vi.hoisted(() => ({
    setJoinAlertAction: vi.fn()
}));
vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => actions);

const { JoinAlertSwitch } = await import("@/app/(app)/router/equipment/join-alert-switch");

afterEach(() => {
    cleanup();
    actions.setJoinAlertAction.mockReset();
});

const TRUSTED = { id: "net-trusted", role: "trusted", name: "Home" };
const GUEST = { id: "net-guest", role: "guest", name: "Guest" };

/** A `VpnRead` driven by real React state, the way `useVpnRead` behaves for a
 *  reader that already has its first answer. */
function Harness({
    network,
    initial
}: {
    network: typeof TRUSTED | typeof GUEST;
    initial: Record<string, boolean> | null;
}) {
    const [data, setData] = useState<{ choices: Record<string, boolean> } | null>(
        initial === null ? null : { choices: initial }
    );
    const joins: VpnRead<{ choices: Record<string, boolean> }> = {
        data,
        error: null,
        confirmed: true,
        reload: () => {},
        poll: () => {},
        set: (next) => {
            setData((current) =>
                typeof next === "function"
                    ? (next as (c: typeof current) => typeof current)(current)
                    : next
            );
        }
    };
    return <JoinAlertSwitch routerId="router-1" network={network} joins={joins} />;
}

describe("JoinAlertSwitch", () => {
    it("defaults on for a trusted network with no saved choice", () => {
        render(<Harness network={TRUSTED} initial={{}} />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    });

    it("defaults off for a guest network with no saved choice", () => {
        render(<Harness network={GUEST} initial={{}} />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
    });

    it("is disabled until the server has answered", () => {
        render(<Harness network={TRUSTED} initial={null} />, { wrapper: MessagesWrapper });
        expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
    });

    it("toggles at once and saves the choice", async () => {
        actions.setJoinAlertAction.mockResolvedValue({});
        render(<Harness network={GUEST} initial={{}} />, { wrapper: MessagesWrapper });
        const toggle = screen.getByRole("switch");
        expect(toggle.getAttribute("aria-checked")).toBe("false");

        await act(async () => {
            fireEvent.click(toggle);
        });

        expect(toggle.getAttribute("aria-checked")).toBe("true");
        expect(actions.setJoinAlertAction).toHaveBeenCalledWith({
            routerId: "router-1",
            networkId: GUEST.id,
            on: true
        });
    });

    it("rolls back and shows the error when the server refuses", async () => {
        actions.setJoinAlertAction.mockResolvedValue({ error: "nope" });
        render(<Harness network={GUEST} initial={{}} />, { wrapper: MessagesWrapper });
        const toggle = screen.getByRole("switch");

        await act(async () => {
            fireEvent.click(toggle);
        });

        expect(toggle.getAttribute("aria-checked")).toBe("false");
        expect(screen.getByRole("alert")).toBeTruthy();
    });
});
