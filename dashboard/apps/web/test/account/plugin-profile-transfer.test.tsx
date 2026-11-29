// @vitest-environment jsdom
/**
 * A device plugin's profiles leave the computer two ways: Export / Import to a
 * file, offered only by an app that says it can, and the account, which keeps
 * them the same on every computer. An imported profile's custom actions stay
 * off until they are turned on, and a round with the account never writes over
 * a change it has not seen.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NO_PLUGIN_PROFILE_RULES, PLUGIN_PROFILE_FILE_FORMAT, pluginProfileFileHash, type PluginProfilesView } from "@polaris/core/device-plugins";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useLocale: () => "en-US",
    useTranslations: () => (key: string, values?: Record<string, string | number>) => (values ? `${key}:${Object.values(values).join(",")}` : key)
}));
vi.mock("@/components/display-format", () => ({ useDisplayFormat: () => ({ time: () => "12:00" }) }));
const toasts = vi.hoisted(() => ({ shown: [] as string[] }));
vi.mock("@polaris/ui", async (importOriginal) => ({ ...(await importOriginal<object>()), useToast: () => ({ show: (toast: { title: string }) => toasts.shown.push(toast.title) }) }));
vi.mock("@/components/confirm-dialog", () => ({ useConfirm: () => [async () => false, null] }));

const { PluginProfiles } = await import("@/app/(app)/account/plugins/plugin-profiles");
const { PluginActions } = await import("@/app/(app)/account/plugins/plugin-actions");
const { syncPluginProfiles } = await import("@/lib/device-plugin-profile-sync");

const PLUGIN = "hercules-stream100";
const view = (over: Partial<PluginProfilesView> = {}): PluginProfilesView => ({
    list: [{ id: "work", name: "Work", rules: NO_PLUGIN_PROFILE_RULES }],
    manual: "work",
    active: { id: "work", reason: "manual", subject: null },
    reads: { meeting: true, front: true },
    ...over
});
const file = (name: string, knob: string) => ({ format: PLUGIN_PROFILE_FILE_FORMAT, version: 1 as const, plugin: PLUGIN, name, rules: NO_PLUGIN_PROFILE_RULES, values: { knob1: knob }, actions: [] });

afterEach(() => {
    cleanup();
    toasts.shown.length = 0;
    vi.unstubAllGlobals();
});

describe("a profile to a file and back", () => {
    it("offers Export and Import only when the app reports it can", () => {
        const bridge = { profile: vi.fn(async () => ({ ok: true, id: null })) };
        render(<PluginProfiles bridge={bridge as never} id={PLUGIN} profiles={view()} />);
        expect(screen.queryByText("plugins.profiles.transfer.export")).toBeNull();
        expect(screen.queryByText("plugins.profiles.sync.title")).toBeNull();
        cleanup();
        render(<PluginProfiles bridge={bridge as never} id={PLUGIN} profiles={view({ transfer: true })} />);
        expect(screen.getByText("plugins.profiles.transfer.export")).toBeTruthy();
    });

    it("exports the profile in use, picks an imported one, and says why an import was refused - but not a cancel", async () => {
        const answers: unknown[] = [{ ok: true, id: "work" }, { ok: true, id: "p2" }, { ok: true, id: "p2" }, { ok: false, error: "other-plugin" }, { ok: false, error: "cancelled" }];
        const bridge = { profile: vi.fn(async () => answers.shift()) };
        render(<PluginProfiles bridge={bridge as never} id={PLUGIN} profiles={view({ transfer: true })} />);
        fireEvent.click(screen.getByText("plugins.profiles.transfer.export"));
        await waitFor(() => expect(bridge.profile).toHaveBeenCalledWith(PLUGIN, { op: "export", profile: "work" }));
        fireEvent.click(screen.getByText("plugins.profiles.transfer.import"));
        await waitFor(() => expect(bridge.profile).toHaveBeenCalledWith(PLUGIN, { op: "pick", profile: "p2" }));
        expect(toasts.shown).toContain("plugins.profiles.transfer.imported");
        fireEvent.click(screen.getByText("plugins.profiles.transfer.import"));
        await waitFor(() => expect(toasts.shown).toContain("plugins.profiles.transfer.other-plugin"));
        const before = toasts.shown.length;
        fireEvent.click(screen.getByText("plugins.profiles.transfer.import"));
        await waitFor(() => expect(bridge.profile).toHaveBeenCalledTimes(5));
        expect(toasts.shown.length).toBe(before);
    });

    it("shows an imported action as off with a way to turn it on, and a press of it says so", async () => {
        const actions = [{ id: "imported-1", name: "Notes", steps: [{ kind: "website", url: "https://example.com/" }], confirmed: false, on: false, disabled: true }];
        const bridge = {
            actions: vi.fn(async (request: { kind: string }) => {
                if (request.kind === "list") return { ok: true, value: { actions, launcher: [], hotkeys: null } };
                if (request.kind === "run") return { ok: true, value: "disabled" };
                if (request.kind === "enable") {
                    actions[0] = { ...actions[0]!, disabled: false };
                    return { ok: true };
                }
                return { ok: false };
            })
        };
        render(<PluginActions bridge={bridge as never} />);
        await screen.findByText(/plugins\.actions\.importedOff/);
        fireEvent.click(screen.getByLabelText("plugins.actions.try"));
        await waitFor(() => expect(toasts.shown).toContain("plugins.actions.disabledRun"));
        fireEvent.click(screen.getByText("plugins.actions.turnOn"));
        await waitFor(() => expect(bridge.actions).toHaveBeenCalledWith({ kind: "enable", id: "imported-1" }));
        await waitFor(() => expect(screen.queryByText("plugins.actions.turnOn")).toBeNull());
    });
});

describe("profiles kept on the account", () => {
    it("sends a change made here, takes one made elsewhere, and keeps both when one profile changed on both sides", async () => {
        const before = file("Work", "calls");
        const here = file("Work", "music");
        const elsewhere = file("Game", "music");
        const there = file("Stream", "calls");
        const bridge = {
            profile: vi.fn(async (_id: string, request: { op: string }) =>
                request.op === "sync-read"
                    ? {
                          ok: true,
                          profiles: [{ id: "work", file: here }, { id: "game", file: before }],
                          marks: { work: { revision: 1, hash: pluginProfileFileHash(before) }, game: { revision: 1, hash: pluginProfileFileHash(before) } }
                      }
                    : { ok: true, id: null }
            )
        };
        const sent: unknown[] = [];
        const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
            if (!init?.method) return Response.json({ profiles: [{ id: "work", revision: 2, file: there }, { id: "game", revision: 2, file: elsewhere }] });
            sent.push(JSON.parse(String(init.body)));
            return Response.json({ ok: true, revision: 3 });
        });
        const outcome = await syncPluginProfiles(bridge as never, PLUGIN, fetcher as never);
        expect(outcome).toEqual({ ok: true, sent: 1, taken: 1, copies: 1, refused: 0 });
        expect(sent).toEqual([{ plugin: PLUGIN, id: "work", baseRevision: 2, file: here }]);
        expect(bridge.profile).toHaveBeenLastCalledWith(PLUGIN, {
            op: "sync-apply",
            profiles: [{ id: "game", file: elsewhere }],
            copies: [there],
            remove: [],
            marks: { work: { revision: 3, hash: pluginProfileFileHash(here) }, game: { revision: 2, hash: pluginProfileFileHash(elsewhere) } }
        });
    });

    it("keeps this computer's version and its old mark when the account refuses a change, copying nothing and writing nothing", async () => {
        const before = file("Work", "calls");
        const here = file("Work", "music");
        const mark = { revision: 1, hash: pluginProfileFileHash(before) };
        const bridge = { profile: vi.fn(async (_id: string, request: { op: string }) => (request.op === "sync-read" ? { ok: true, profiles: [{ id: "work", file: here }], marks: { work: mark } } : { ok: true, id: null })) };
        const fetcher = vi.fn(async (_url: string, init?: RequestInit) =>
            init?.method ? Response.json({ ok: false, current: null }, { status: 409 }) : Response.json({ profiles: [{ id: "work", revision: 1, file: before }] })
        );
        expect(await syncPluginProfiles(bridge as never, PLUGIN, fetcher as never)).toEqual({ ok: true, sent: 0, taken: 0, copies: 0, refused: 1 });
        // Nothing came back and the marks stand: the app is not written to at all.
        expect(bridge.profile).toHaveBeenCalledTimes(1);
    });

    it("leaves everything here as it is when the account cannot be reached or the app is too old", async () => {
        const bridge = { profile: vi.fn(async () => ({ ok: true, profiles: [], marks: {} })) };
        expect(await syncPluginProfiles(bridge as never, PLUGIN, (async () => Promise.reject(new Error("offline"))) as never)).toEqual({ ok: false, error: "offline" });
        expect(bridge.profile).toHaveBeenCalledTimes(1);
        const old = { profile: vi.fn(async () => ({ ok: false, error: "bad-request" })) };
        expect(await syncPluginProfiles(old as never, PLUGIN, vi.fn() as never)).toEqual({ ok: false, error: "app" });
    });

    it("syncs once when the page opens and shows how it went", async () => {
        const bridge = { profile: vi.fn(async (_id: string, request: { op: string }) => (request.op === "sync-read" ? { ok: true, profiles: [], marks: {} } : { ok: true, id: null })) };
        vi.stubGlobal("fetch", vi.fn(async () => Response.json({ profiles: [] })));
        render(<PluginProfiles bridge={bridge as never} id={PLUGIN} profiles={view({ sync: true })} />);
        await screen.findByText("plugins.profiles.sync.done:12:00");
        expect(bridge.profile).toHaveBeenCalledWith(PLUGIN, { op: "sync-read" });
    });
});
