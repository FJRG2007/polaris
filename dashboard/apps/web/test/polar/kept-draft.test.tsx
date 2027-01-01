// @vitest-environment jsdom
import { useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useKeptDraft } from "@/components/polar/use-kept-draft";

const box = (key: string | null) =>
    renderHook(
        ({ name }) => {
            const [value, set] = useState("");
            useKeptDraft(name, value, set);
            return { value, set };
        },
        { initialProps: { name: key } }
    );

describe("what is typed and not sent", () => {
    beforeEach(() => window.localStorage.clear());

    it("is there again after the box is drawn anew, and goes once emptied", () => {
        const first = box("code:1");
        act(() => first.result.current.set("half a thought"));
        first.unmount();
        const second = box("code:1");
        expect(second.result.current.value).toBe("half a thought");
        act(() => second.result.current.set(""));
        expect(box("code:1").result.current.value).toBe("");
    });

    it("drops the new chat's words when sending turns it into a chat", () => {
        const drawn = box("chat-new");
        act(() => drawn.result.current.set("hello"));
        act(() => {
            drawn.result.current.set("");
            drawn.rerender({ name: "chat:1" });
        });
        expect(window.localStorage.getItem("polar.draft.chat-new")).toBeNull();
    });

    it("keeps nothing without a key", () => {
        const drawn = box(null);
        act(() => drawn.result.current.set("private"));
        expect(window.localStorage.length).toBe(0);
    });
});
