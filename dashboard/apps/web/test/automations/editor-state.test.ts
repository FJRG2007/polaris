/** The words the editor's top bar, banner and Publish button agree on. */

import { describe, expect, it } from "vitest";
import {
    canPublish,
    editorState,
    hasUnpublishedChanges,
    lastStepByNode,
    stepFailed
} from "@/app/(app)/automations/[id]/editor-state";

const base = { published: true, enabled: true, draftDiffers: false, unsaved: false };

describe("the state of an automation", () => {
    it("is a draft until something is published", () => {
        expect(editorState({ ...base, published: false, draftDiffers: true })).toBe("draft");
    });

    it("is live when the draft is what runs", () => {
        expect(editorState(base)).toBe("live");
    });

    it("is live with unpublished changes when the saved or the unsaved draft differs", () => {
        expect(editorState({ ...base, draftDiffers: true })).toBe("liveChanged");
        expect(editorState({ ...base, unsaved: true })).toBe("liveChanged");
    });

    it("is paused when published but switched off, changes or not", () => {
        expect(editorState({ ...base, enabled: false })).toBe("paused");
        expect(editorState({ ...base, enabled: false, draftDiffers: true })).toBe("paused");
    });
});

describe("publishing", () => {
    it("has something to do for a first publish and for changes over the live version", () => {
        expect(canPublish({ ...base, published: false, draftDiffers: true })).toBe(true);
        expect(canPublish({ ...base, draftDiffers: true })).toBe(true);
        expect(canPublish(base)).toBe(false);
    });

    it("counts changes only on something that is published", () => {
        expect(hasUnpublishedChanges({ ...base, published: false, draftDiffers: true })).toBe(
            false
        );
        expect(hasUnpublishedChanges({ ...base, unsaved: true })).toBe(true);
    });
});

describe("a test run's steps", () => {
    const step = (nodeId: string, status: string, extra: object = {}) => ({
        nodeId,
        status,
        error: null,
        input: null,
        output: null,
        ...extra
    });

    it("keeps the newest step of each node and knows the one that failed", () => {
        const steps = lastStepByNode([
            step("a", "succeeded", { output: 1 }),
            step("a", "succeeded", { output: 2 }),
            step("b", "failed", { error: "x" })
        ]);
        expect(steps.a?.output).toBe(2);
        expect(stepFailed(steps.b)).toBe(true);
        expect(stepFailed(steps.a)).toBe(false);
        expect(stepFailed(undefined)).toBe(false);
    });
});
