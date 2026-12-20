import { describe, expect, it } from "vitest";
import { newestSealingNotice, watchSealingNotices } from "@/lib/chat/e2ee/sealing-notice-watch";
import { SEALING_NOTICE_BODIES } from "@/lib/chat/notice-text";

const message = (body: string) => ({ kind: "user", body });
const notice = (state: "on" | "off") => ({ kind: "system", body: SEALING_NOTICE_BODIES[state] });

describe("newestSealingNotice", () => {
    it("reads the last encryption line, ignoring other rows", () => {
        expect(newestSealingNotice([notice("on"), message("hi"), notice("off"), message("later")])).toBe("off");
        expect(newestSealingNotice([message("hi")])).toBeNull();
    });

    it("ignores a user message that merely repeats the words", () => {
        expect(newestSealingNotice([{ kind: "user", body: SEALING_NOTICE_BODIES.on }])).toBeNull();
    });
});

describe("watchSealingNotices", () => {
    it("does not call a conversation opened already sealed a change", () => {
        const watch = watchSealingNotices();
        expect(watch.observe([notice("on"), message("a")])).toBe(false);
        expect(watch.observe([notice("on"), message("a"), message("b")])).toBe(false);
    });

    it("sees the switch turning on without a reload", () => {
        const watch = watchSealingNotices();
        expect(watch.observe([message("a")])).toBe(false);
        expect(watch.observe([message("a"), notice("on")])).toBe(true);
        // The same window drawn again says nothing new.
        expect(watch.observe([message("a"), notice("on"), message("b")])).toBe(false);
    });

    it("sees it turning off, and on again", () => {
        const watch = watchSealingNotices();
        watch.observe([notice("on")]);
        expect(watch.observe([notice("on"), notice("off")])).toBe(true);
        expect(watch.observe([notice("on"), notice("off"), notice("on")])).toBe(true);
    });
});
