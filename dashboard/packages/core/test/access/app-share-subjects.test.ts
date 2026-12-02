/**
 * A share subject an installed app declares in its manifest (BUG-0230): known
 * with its own words once registered, never a core one taken over, never
 * another app's, and gone with its app.
 */

import { afterEach, describe, expect, it } from "vitest";
import * as core from "../../src/index.js";

const label = { "en-US": "a widget", "es-ES": "un widget" };

afterEach(() => core.retainAppShareSubjects([]));

describe("an app's share subject", () => {
    it("is unknown until its app registers it", () => {
        expect(core.isGrantSubject("widgets.widget")).toBe(false);
        expect(core.grantCapabilities("widgets.widget")).toEqual([]);
        expect(core.atLeast("widgets.widget", "view", "view")).toBe(false);
    });

    it("carries the vocabulary its manifest gives", () => {
        core.registerAppShareSubjects("widgets", [
            { subject: "widgets.widget", capabilities: ["view", "control"], actions: ["watch", "open"], principals: ["role"], table: "Widget", label }
        ]);
        expect(core.isGrantSubject("widgets.widget")).toBe(true);
        expect(core.appShareSubject("widgets.widget")).toMatchObject({ app: "widgets", table: "Widget", label });
        expect(core.grantCapabilities("widgets.widget")).toEqual(["view", "control"]);
        expect(core.atLeast("widgets.widget", "control", "view")).toBe(true);
        expect(core.atLeast("widgets.widget", "view", "control")).toBe(false);
        expect(core.strongest("widgets.widget", ["view", "control"])).toBe("control");
        expect(core.grantActions("widgets.widget", "view", [])).toEqual(["watch"]);
        expect(core.grantActions("widgets.widget", "control", [])).toEqual(["watch", "open"]);
        expect(core.subjectPrincipals("widgets.widget")).toEqual(["role"]);
    });

    it("goes to everybody unless it says otherwise", () => {
        core.registerAppShareSubjects("widgets", [{ subject: "widgets.widget", capabilities: ["view"], label }]);
        expect(core.subjectPrincipals("widgets.widget")).toEqual(core.GRANT_PRINCIPALS);
    });

    it("never takes over a core subject or another app's, and refuses a malformed one", () => {
        core.registerAppShareSubjects("widgets", [{ subject: "widgets.widget", capabilities: ["view"], label }]);
        core.registerAppShareSubjects("intruder", [
            { subject: "widgets.widget", capabilities: ["view", "admin"], label },
            { subject: "chat.space", capabilities: ["admin"], label },
            { subject: "Bad Subject", capabilities: ["view"], label },
            { subject: "intruder.empty", capabilities: [], label },
            { subject: "intruder.unnamed", capabilities: ["view"], label: {} }
        ]);
        expect(core.appShareSubject("widgets.widget")?.app).toBe("widgets");
        expect(core.grantCapabilities("widgets.widget")).toEqual(["view"]);
        expect(core.grantCapabilities("chat.space")).toEqual(["member", "admin"]);
        expect(core.isGrantSubject("Bad Subject")).toBe(false);
        expect(core.isGrantSubject("intruder.empty")).toBe(false);
        expect(core.isGrantSubject("intruder.unnamed")).toBe(false);
    });

    it("goes with its app", () => {
        core.registerAppShareSubjects("widgets", [{ subject: "widgets.widget", capabilities: ["view"], label }]);
        core.retainAppShareSubjects(["other"]);
        expect(core.isGrantSubject("widgets.widget")).toBe(false);
    });
});
