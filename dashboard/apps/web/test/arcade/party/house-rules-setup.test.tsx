// @vitest-environment jsdom

/** The house rules as picked when a game is started. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { useHouseRules } from "../../../../arcade/src/screens/party/use-rules";
import { RulesSetup } from "../../../../arcade/src/screens/kit/party/rules-setup";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string) => key
}));

function Setup() {
    const state = useHouseRules("sea");
    return <RulesSetup kind="sea" state={state} />;
}

const toggle = () => screen.getByRole("switch", { name: "party.house.options.sea.hitAgain" });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

/** The account's saved rules, and whether a save is taken. */
function server(saved: Record<string, unknown>, ok = true) {
    const fetch = vi.fn(async (_: string, init?: RequestInit) => ({
        ok: init?.method === "PUT" ? ok : true,
        json: async () => ({ rules: saved })
    }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
}

afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
});

describe("setting up house rules", () => {
    it("prefills the saved ones and goes back to standard", async () => {
        server({ hitAgain: false });
        render(<Setup />);
        await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
        fireEvent.click(button("party.house.reset"));
        expect(toggle().getAttribute("aria-checked")).toBe("true");
    });

    it("saves them and keeps them for the next time", async () => {
        const fetch = server({});
        render(<Setup />);
        fireEvent.click(toggle());
        fireEvent.click(button("party.house.save"));
        const put = fetch.mock.calls.find(([, init]) => init?.method === "PUT")!;
        expect(JSON.parse(String(put[1]!.body))).toMatchObject({
            kind: "sea",
            rules: { hitAgain: false }
        });
        expect(button("party.house.saved").disabled).toBe(true);
        cleanup();
        // Offline: the browser's copy prefills
        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
        render(<Setup />);
        expect(toggle().getAttribute("aria-checked")).toBe("false");
    });

    it("says so and undoes a save the server refuses", async () => {
        server({}, false);
        render(<Setup />);
        fireEvent.click(toggle());
        fireEvent.click(button("party.house.save"));
        await waitFor(() => expect(screen.getByText("party.house.saveFailed")).toBeTruthy());
        expect(button("party.house.save").disabled).toBe(false);
    });
});
