// @vitest-environment jsdom

/** Five dice pressed the way a player presses them. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const target = (name: string) => document.querySelector<HTMLElement>(`[data-target="${name}"]`)!;

afterEach(cleanup);

describe("five dice on screen", () => {
    it("throws, keeps a die and writes a box", () => {
        render(
            <LocalMatch
                kind="sheet"
                names={["Ana"]}
                rules={{ ...defaultRules("sheet"), players: 1 }}
            />
        );
        expect(target("box-12")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "party.sheet.roll:3" }));
        fireEvent.click(target("die-0"));
        expect(target("die-0").getAttribute("aria-pressed")).toBe("true");
        fireEvent.click(screen.getByRole("button", { name: "party.sheet.roll:2" }));
        fireEvent.click(target("box-12"));
        expect(screen.getByText(/^party\.sheet\.scored:Ana,party\.sheet\.boxes\.chance,/)).toBeTruthy();
        expect(screen.getByRole("button", { name: "party.sheet.roll:3" })).toBeTruthy();
    });
});
