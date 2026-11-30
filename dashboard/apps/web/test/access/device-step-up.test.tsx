// @vitest-environment jsdom
/**
 * Destructive device moves need a fresh proof, so a stolen device that is still
 * signed in cannot sign its owner out, block their other devices, or take a
 * passkey away from them.
 *
 * Three layers, each tested here: the refusal itself (`stepUpRefusal`), the
 * screens' retry loop (`useStepUpGate`), and a source check that every action the
 * gate is meant to cover still calls it - so a new path that forgets is caught
 * here rather than by the person locked out.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const granted = { current: false };
vi.mock("@/lib/step-up-grant", () => ({ stepUpGranted: async () => granted.current }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/components/step-up-dialog", () => ({ StepUpDialog: () => null }));
vi.mock("@/components/step-up-fields", () => ({ StepUpFields: () => null }));
vi.mock("@/lib/step-up-proof-client", () => ({ stepUpProofToSend: async (proof: unknown) => proof }));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: async () => ({}) }));
vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));

const { stepUpRefusal } = await import("../../src/lib/step-up-gate");
const { useStepUpGate } = await import("../../src/components/use-step-up-gate");

beforeEach(() => {
    granted.current = false;
});

describe("stepUpRefusal", () => {
    it("refuses with the flag that tells the screen to ask, until the session proves itself", async () => {
        expect(await stepUpRefusal({ id: "u", sessionId: "s" }, "device-security")).toEqual({
            error: "errors.confirmFirst",
            stepUp: true
        });
        granted.current = true;
        expect(await stepUpRefusal({ id: "u", sessionId: "s" }, "device-security")).toBeNull();
    });
});

describe("useStepUpGate", () => {
    it("passes an answer that needs no proof straight through", async () => {
        const { result } = renderHook(() => useStepUpGate("device-security"));
        const attempt = vi.fn(async () => ({ error: undefined as string | undefined }));
        let answer: unknown;
        await act(async () => {
            answer = await result.current.run(attempt);
        });
        expect(answer).toEqual({ error: undefined });
        expect(attempt).toHaveBeenCalledTimes(1);
        expect(result.current.pending).toBe(false);
    });

    it("waits for the proof, then runs the action again and hands back that answer", async () => {
        const { result } = renderHook(() => useStepUpGate("device-security"));
        const attempt = vi
            .fn<() => Promise<{ error?: string; stepUp?: boolean }>>()
            .mockResolvedValueOnce({ error: "errors.confirmFirst", stepUp: true })
            .mockResolvedValueOnce({});
        let waiting!: Promise<unknown>;
        await act(async () => {
            waiting = result.current.run(attempt);
        });
        expect(result.current.pending).toBe(true);
        const dialog = result.current.dialog as { props: { onOpenChange: (open: boolean) => void; onProved: () => Promise<void> } };
        // The dialog closes itself and reports the proof in the same tick.
        await act(async () => {
            dialog.props.onOpenChange(false);
            await dialog.props.onProved();
        });
        expect(await waiting).toEqual({});
        expect(attempt).toHaveBeenCalledTimes(2);
    });

    it("answers null and does not run again when the reader backs out", async () => {
        const { result } = renderHook(() => useStepUpGate("device-security"));
        const attempt = vi.fn(async () => ({ error: "errors.confirmFirst", stepUp: true }));
        let waiting!: Promise<unknown>;
        await act(async () => {
            waiting = result.current.run(attempt);
        });
        const dialog = result.current.dialog as { props: { onOpenChange: (open: boolean) => void } };
        await act(async () => {
            dialog.props.onOpenChange(false);
            await new Promise((resolve) => setTimeout(resolve, 5));
        });
        expect(await waiting).toBeNull();
        expect(attempt).toHaveBeenCalledTimes(1);
        expect(result.current.pending).toBe(false);
    });
});

describe("the actions the gate covers", () => {
    const src = (path: string) => readFileSync(join(__dirname, "../../src/app/(app)", path), "utf8");

    /** The body of one exported action, up to the next export. */
    function body(file: string, name: string): string {
        const start = file.indexOf(`export async function ${name}(`);
        expect(start, `${name} exists`).toBeGreaterThan(-1);
        const next = file.indexOf("\nexport ", start + 1);
        return file.slice(start, next === -1 ? undefined : next);
    }

    it.each([
        ["account/sessions/actions.ts", "revokeSessionAction", "device-security"],
        ["account/sessions/actions.ts", "revokeOtherSessionsAction", "device-security"],
        ["account/sessions/actions.ts", "removeSealedDeviceAction", "device-security"],
        ["account/sessions/actions.ts", "signOutTrustedDeviceAction", "device-security"],
        ["account/sessions/actions.ts", "disconnectExtensionAction", "device-security"],
        ["account/sessions/actions.ts", "signOutDeviceSessionAction", "device-security"],
        ["account/sessions/actions.ts", "signOutDeviceGroupAction", "device-security"],
        ["account/sessions/actions.ts", "blockDeviceAction", "device-security"],
        ["account/sessions/actions.ts", "reportCompromisedDeviceAction", "device-security"],
        ["account/security/passkey-actions.ts", "removePasskeyAction", "device-security"],
        ["admin/security/breach-actions.ts", "respondToBreachAction", "breach-response"]
    ])("%s %s asks for a fresh proof", (path, name, purpose) => {
        expect(body(src(path), name)).toContain(`stepUpRefusal(`);
        expect(body(src(path), name)).toContain(`"${purpose}"`);
    });
});
