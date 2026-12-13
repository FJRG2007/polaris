// @vitest-environment jsdom
/**
 * The session-limits card as a person meets it: what a layer above set is shown
 * on the field, a field with nothing left to choose is locked, a value past the
 * inherited cap is refused as it is typed (Save stays off), and a valid change is
 * what reaches the server - in English and in Spanish.
 */

import * as core from "@polaris/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { translatorFor } from "@/lib/i18n/translate";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const locale = vi.hoisted(() => ({ value: "en-US" as "en-US" | "es-ES" }));

vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: (namespace: string) => translatorFor(locale.value, namespace as never)
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/components/use-step-up-gate", () => ({
    useStepUpGate: () => ({ run: async <T,>(attempt: () => Promise<T>) => attempt(), dialog: null })
}));

import { SessionLimitsCard } from "@/components/session-limits-card";

const inherited = core.stackSessionLimits([
    {
        source: "instance",
        limits: {
            ...core.EMPTY_SESSION_LIMIT_LAYER,
            maxSignedIn: 3,
            maxActive: 1,
            newDevice: "passkey"
        }
    }
]);

function input(field: string): HTMLInputElement {
    return document.getElementById(`session-limits-${field}-input`) as HTMLInputElement;
}

afterEach(cleanup);

describe("the session-limits card", () => {
    it("shows what is inherited, locks what cannot be lowered, and refuses more than the cap", async () => {
        locale.value = "en-US";
        const onSave = vi.fn(async () => ({ ok: "Saved" }));
        render(
            <SessionLimitsCard
                level="account"
                value={core.EMPTY_SESSION_LIMIT_LAYER}
                inherited={inherited}
                onSave={onSave}
                stepUpPurpose="account-profile"
            />
        );
        expect(document.body.textContent).toContain("3 at most, set by this Polaris.");
        expect(document.body.textContent).toContain(
            'At least "Ask for a passkey", set by this Polaris.'
        );
        // One device at a time is already the least there is.
        expect(input("maxActive").disabled).toBe(true);
        const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
        expect(save.disabled).toBe(true);

        fireEvent.change(input("maxSignedIn"), { target: { value: "5" } });
        expect(document.body.textContent).toContain("Can't be more than 3, set by this Polaris.");
        expect(save.disabled).toBe(true);

        fireEvent.change(input("maxSignedIn"), { target: { value: "abc" } });
        expect(document.body.textContent).toContain(
            "Enter a whole number from 1 to 100, or leave it empty."
        );

        fireEvent.change(input("maxSignedIn"), { target: { value: "2" } });
        expect(save.disabled).toBe(false);
        await act(async () => {
            fireEvent.click(save);
        });
        expect(onSave).toHaveBeenCalledWith({ ...core.EMPTY_SESSION_LIMIT_LAYER, maxSignedIn: 2 });
        expect(document.body.textContent).toContain("Saved");
    });

    it("leaves Save off for a value typed and put back", () => {
        locale.value = "en-US";
        render(
            <SessionLimitsCard
                level="instance"
                value={{ ...core.EMPTY_SESSION_LIMIT_LAYER, maxSignedIn: 4 }}
                inherited={null}
                onSave={async () => ({})}
                stepUpPurpose="lower-security"
            />
        );
        const field = input("maxSignedIn");
        fireEvent.change(field, { target: { value: "6" } });
        fireEvent.change(field, { target: { value: "4" } });
        expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
            true
        );
    });

    it("speaks Spanish", () => {
        locale.value = "es-ES";
        render(
            <SessionLimitsCard
                level="organization"
                value={core.EMPTY_SESSION_LIMIT_LAYER}
                inherited={inherited}
                onSave={async () => ({})}
                stepUpPurpose="lower-security"
            />
        );
        expect(document.body.textContent).toContain("Sesiones y dispositivos");
        expect(document.body.textContent).toContain("Como mucho 3, fijado por este Polaris.");
    });
});
