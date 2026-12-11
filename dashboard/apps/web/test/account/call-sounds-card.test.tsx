// @vitest-environment jsdom
/**
 * The call sounds card: one row per Discord sound, labeled from the real
 * message files in both languages, every switch on by default, and a switch
 * turned off is stored on this device and read back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enUS from "../../messages/en-US/accountNotifications.json";
import esES from "../../messages/es-ES/accountNotifications.json";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const messages = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string, values?: Record<string, string>) => {
        const found = key
            .split(".")
            .reduce<unknown>(
                (node, part) => (node as Record<string, unknown> | undefined)?.[part],
                messages.current
            );
        if (typeof found !== "string") throw new Error(`missing message ${key}`);
        return found.replace(/\{(\w+)\}/g, (_, name: string) => values?.[name] ?? "");
    }
}));
const played = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/call-sounds", () => ({
    playCallSound: (name: string) => played.push(name),
    startRinging: () => () => undefined
}));

const { CallSoundsCard } = await import("@/app/(app)/account/notifications/call-sounds-card");
const prefs = await import("@/lib/call-cue-prefs");

/** This runtime's jsdom has no local storage of its own - see audio-levels. */
function freshStorage(): void {
    const kept = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
        configurable: true,
        value: {
            getItem: (key: string) => kept.get(key) ?? null,
            setItem: (key: string, value: string) => void kept.set(key, value),
            removeItem: (key: string) => void kept.delete(key),
            clear: () => kept.clear()
        }
    });
}

beforeEach(freshStorage);
afterEach(() => {
    cleanup();
    played.length = 0;
});

describe("the call sounds card", () => {
    for (const [locale, file] of [
        ["en-US", enUS],
        ["es-ES", esES]
    ] as const) {
        it(`lists every sound, on by default, in ${locale}`, () => {
            messages.current = file as Record<string, unknown>;
            render(<CallSoundsCard />);
            const switches = screen.getAllByRole("switch");
            expect(switches).toHaveLength(prefs.CALL_CUES.length);
            for (const cue of prefs.CALL_CUES) {
                const label = file.callSounds.cues[cue];
                expect(label.length).toBeGreaterThan(0);
                expect(screen.getByRole("switch", { name: label })).toBeTruthy();
            }
            for (const control of switches) {
                expect(control.getAttribute("aria-checked")).toBe("true");
            }
        });
    }

    it("stores a switch turned off and plays the preview", () => {
        messages.current = enUS as Record<string, unknown>;
        render(<CallSoundsCard />);
        const join = enUS.callSounds.cues.userJoin;
        fireEvent.click(screen.getByRole("switch", { name: join }));
        expect(prefs.callCuePrefs().userJoin).toBe(false);
        expect(screen.getByRole("switch", { name: join }).getAttribute("aria-checked")).toBe(
            "false"
        );
        fireEvent.click(screen.getByRole("button", { name: `Hear ${join}` }));
        expect(played).toEqual(["join"]);
    });
});
