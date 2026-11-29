import { describe, expect, it } from "vitest";
import * as plugins from "../src/device-plugins.js";

const SETTINGS: plugins.PluginSetting[] = [
    { kind: "choice", key: "knob1", group: "knobs", label: { "en-US": "Knob 1" }, default: "calls", options: ["calls", "music"].map((value) => ({ value, label: { "en-US": value } })) },
    { kind: "action", key: "button1", group: "buttons", label: { "en-US": "Button 1" }, default: null }
];

const OPEN: plugins.DeviceAction = { id: "open-notes", name: "Notes", steps: [{ kind: "website", url: "https://example.com/notes" }] };

function file(name: string, knob1: string, button1: string | null = null, actions: plugins.DeviceAction[] = []): plugins.PluginProfileFile {
    return { format: plugins.PLUGIN_PROFILE_FILE_FORMAT, version: 1, plugin: "hercules-stream100", name, rules: plugins.NO_PLUGIN_PROFILE_RULES, values: { knob1, button1 }, actions };
}

const mark = (revision: number, of: plugins.PluginProfileFile) => ({ revision, hash: plugins.pluginProfileFileHash(of) });

describe("a profile kept on the account", () => {
    it("fingerprints the same profile the same whatever order its keys are in", () => {
        const a = file("Work", "music");
        const b = { ...a, values: { button1: null, knob1: "music" } };
        expect(plugins.pluginProfileFileHash(a)).toBe(plugins.pluginProfileFileHash(b));
        expect(plugins.pluginProfileFileHash(a)).not.toBe(plugins.pluginProfileFileHash(file("Work", "calls")));
        expect(plugins.pluginProfileFileHash(a)).toMatch(/^[0-9a-f]{16}$/);
    });

    it("sends a new profile from revision 0 and takes one the account has that this computer never saw", () => {
        const work = file("Work", "music");
        const game = file("Game", "calls");
        const plan = plugins.planPluginProfileSync([{ id: "work", file: work }], {}, [{ id: "game", revision: 3, file: game }]);
        expect(plan.send).toEqual([{ id: "work", baseRevision: 0, file: work, hash: plugins.pluginProfileFileHash(work) }]);
        expect(plan.take).toEqual([{ id: "game", file: game }]);
        expect(plan.marks).toEqual({ game: mark(3, game) });
    });

    it("sends a change made here from the revision it was made from, and takes one made elsewhere", () => {
        const before = file("Work", "calls");
        const here = file("Work", "music");
        const sent = plugins.planPluginProfileSync([{ id: "work", file: here }], { work: mark(2, before) }, [{ id: "work", revision: 2, file: before }]);
        expect(sent.send).toEqual([{ id: "work", baseRevision: 2, file: here, hash: plugins.pluginProfileFileHash(here) }]);
        expect(sent.take).toEqual([]);

        const elsewhere = file("Work", "music");
        const taken = plugins.planPluginProfileSync([{ id: "work", file: before }], { work: mark(2, before) }, [{ id: "work", revision: 3, file: elsewhere }]);
        expect(taken.send).toEqual([]);
        expect(taken.take).toEqual([{ id: "work", file: elsewhere }]);
        expect(taken.marks.work).toEqual(mark(3, elsewhere));
    });

    it("keeps both when the same profile changed here and elsewhere: this one goes up, the account's stays as a copy", () => {
        const before = file("Work", "calls");
        const here = file("Work", "music", "custom:open-notes", [OPEN]);
        const there = file("Work", "music");
        const plan = plugins.planPluginProfileSync([{ id: "work", file: here }], { work: mark(2, before) }, [{ id: "work", revision: 4, file: there }]);
        expect(plan.send).toEqual([{ id: "work", baseRevision: 4, file: here, hash: plugins.pluginProfileFileHash(here) }]);
        expect(plan.copies).toEqual([{ id: "work", file: there }]);
        expect(plan.take).toEqual([]);
    });

    it("deletes on the account a profile deleted here, unless it changed there meanwhile", () => {
        const work = file("Work", "calls");
        expect(plugins.planPluginProfileSync([], { work: mark(2, work) }, [{ id: "work", revision: 2, file: work }]).send).toEqual([{ id: "work", baseRevision: 2, file: null, hash: null }]);
        const changed = file("Work", "music");
        const plan = plugins.planPluginProfileSync([], { work: mark(2, work) }, [{ id: "work", revision: 3, file: changed }]);
        expect(plan.send).toEqual([]);
        expect(plan.take).toEqual([{ id: "work", file: changed }]);
    });

    it("removes here a profile deleted elsewhere only when it did not change here", () => {
        const work = file("Work", "calls");
        const gone = [{ id: "work", revision: 3, file: null }];
        expect(plugins.planPluginProfileSync([{ id: "work", file: work }], { work: mark(2, work) }, gone).remove).toEqual(["work"]);
        const changed = file("Work", "music");
        const kept = plugins.planPluginProfileSync([{ id: "work", file: changed }], { work: mark(2, work) }, gone);
        expect(kept.remove).toEqual([]);
        expect(kept.send).toEqual([{ id: "work", baseRevision: 3, file: changed, hash: plugins.pluginProfileFileHash(changed) }]);
    });

    it("agrees without sending anything when both sides already match", () => {
        const work = file("Work", "music");
        const plan = plugins.planPluginProfileSync([{ id: "work", file: work }], {}, [{ id: "work", revision: 5, file: work }]);
        expect(plan.send).toEqual([]);
        expect(plan.marks).toEqual({ work: mark(5, work) });
    });

    it("takes the account's profiles under their own id, adding only the custom actions this computer lacks", () => {
        const stored: plugins.PluginProfiles = { manual: "old", list: [{ id: "old", name: "Old", rules: plugins.NO_PLUGIN_PROFILE_RULES, values: { knob1: "calls", button1: null } }, { id: "work", name: "Work", rules: plugins.NO_PLUGIN_PROFILE_RULES, values: { knob1: "calls", button1: null } }] };
        const out = plugins.applySyncedPluginProfiles(
            "hercules-stream100",
            SETTINGS,
            stored,
            [
                { id: "work", file: file("Work", "music", "custom:open-notes", [OPEN]) },
                { id: "game", file: file("Old", "calls", "custom:missing") }
            ],
            ["old"],
            new Set()
        );
        expect(out.profiles.manual).toBeNull();
        expect(out.profiles.list.map((item) => [item.id, item.name, item.values])).toEqual([
            ["work", "Work", { knob1: "music", button1: "custom:open-notes" }],
            ["game", "Old", { knob1: "calls", button1: null }]
        ]);
        expect(out.actions).toEqual([OPEN]);
        expect(plugins.applySyncedPluginProfiles("hercules-stream100", SETTINGS, stored, [{ id: "work", file: file("Work", "music", "custom:open-notes", [OPEN]) }], [], new Set(["open-notes"])).actions).toEqual([]);
    });

    it("refuses a sync request or answer of the wrong shape", () => {
        expect(plugins.pluginProfileSyncRequestSchema.safeParse({ op: "sync-apply", profiles: [], copies: [], remove: ["default"], marks: {} }).success).toBe(false);
        expect(plugins.accountPluginProfileChangeSchema.safeParse({ plugin: "hercules-stream100", id: "work", baseRevision: -1, file: null }).success).toBe(false);
        expect(plugins.accountPluginProfileChangeSchema.safeParse({ plugin: "hercules-stream100", id: "work", baseRevision: 0, file: null }).success).toBe(true);
    });
});
