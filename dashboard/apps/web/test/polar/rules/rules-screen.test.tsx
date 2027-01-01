// @vitest-environment jsdom

/** A rule that no longer reads is shown for what it does, and can be ended. */

import { rule } from "./fixtures";
import { withMessages } from "../../setup/i18n";
import type { Rule } from "@/lib/polar/rules/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({ rules: [] as unknown[], deleted: vi.fn(), editing: vi.fn() }));

vi.mock("@/app/(app)/polar/settings/rules-actions", () => ({
    rulesPageAction: async () => ({
        ok: true,
        value: { rules: state.rules, counts: {}, deleted: [], retentionDays: 30 }
    }),
    deleteRuleAction: async (...args: unknown[]) => {
        state.deleted(...args);
        return { ok: true, value: null };
    }
}));
vi.mock("@/components/polar/rules/rule-log", () => ({ RuleLog: () => null }));
vi.mock("@/components/polar/rules/rule-try", () => ({ RuleTry: () => null }));
vi.mock("@/components/polar/rules/rule-editor", () => ({
    RuleEditor: (props: unknown) => {
        state.editing(props);
        return null;
    }
}));

const { RulesScreen } = await import("@/components/polar/rules/rules-screen");

const who = { teams: [], users: ["someone"], apiKeys: [], agents: [] };
const broken = (mode: Rule["mode"] = "on"): Rule => ({
    ...rule({ action: "block", who }, { id: "broken", mode }),
    name: "Old rule",
    unreadable: true
});
const show = (locale: "en-US" | "es-ES" = "en-US") =>
    render(
        withMessages(
            <RulesScreen scopes={[{ level: "user", ownerId: "me", name: "" }]} readOnly={false} />,
            locale
        )
    );

beforeEach(() => {
    vi.clearAllMocks();
    state.rules = [broken()];
});
afterEach(cleanup);

describe("a rule that cannot be read, in the list", () => {
    it("says it is stopping Polar, in both languages", async () => {
        show();
        expect(await screen.findByText("Can't be read")).toBeTruthy();
        expect(screen.getByText(/Polar is stopped for everyone this rule covers/)).toBeTruthy();
        cleanup();
        show("es-ES");
        expect(await screen.findByText("No se puede leer")).toBeTruthy();
        expect(screen.getByText(/Polar está parado/)).toBeTruthy();
    });

    it("does not say so of one that is off", async () => {
        state.rules = [broken("off")];
        show();
        expect(await screen.findByText(/it stops nobody/)).toBeTruthy();
        expect(screen.queryByText(/Polar is stopped/)).toBeNull();
    });

    it("offers no state, which would save what stands for it", async () => {
        show();
        await screen.findByText("Can't be read");
        expect(screen.queryByLabelText("State of Old rule")).toBeNull();
    });

    it("is written again from scratch, for the people it still names", async () => {
        show();
        fireEvent.click(await screen.findByLabelText("Edit Old rule"));
        expect(state.editing.mock.lastCall![0]).toMatchObject({
            existing: { id: "broken", version: 1 },
            initial: {
                name: "Old rule",
                mode: "monitor",
                definition: { who, when: { conditions: [] } }
            }
        });
    });

    it("is deleted", async () => {
        show();
        fireEvent.click(await screen.findByLabelText("Delete Old rule"));
        const dialog = await screen.findByRole("dialog");
        fireEvent.click(within(dialog).getByRole("button", { name: /^Delete/ }));
        await waitFor(() =>
            expect(state.deleted).toHaveBeenCalledWith({ level: "user" }, "broken")
        );
    });
});
