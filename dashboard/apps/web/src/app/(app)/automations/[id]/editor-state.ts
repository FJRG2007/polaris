/**
 * What the editor says about the automation as a whole - is it running, and do
 * the edits on screen run yet - derived in one place so the top bar, the
 * banner and the Publish button never disagree. Pure, so the tests walk it.
 */

export type EditorState = "draft" | "live" | "liveChanged" | "paused";

export interface EditorStateInput {
    /** A version has been published. */
    readonly published: boolean;
    /** The automation is switched on. */
    readonly enabled: boolean;
    /** The saved draft is not the live version. */
    readonly draftDiffers: boolean;
    /** There are edits on screen that are not saved yet. */
    readonly unsaved: boolean;
}

/** Edits that exist (saved or not) and are not the live version: they run only once published. */
export function hasUnpublishedChanges(input: EditorStateInput): boolean {
    return input.published && (input.draftDiffers || input.unsaved);
}

export function editorState(input: EditorStateInput): EditorState {
    if (!input.published) return "draft";
    if (!input.enabled) return "paused";
    return hasUnpublishedChanges(input) ? "liveChanged" : "live";
}

/** Whether the Publish action has something to do: a first publish, or changes on top of the live one. */
export function canPublish(input: EditorStateInput): boolean {
    return !input.published || hasUnpublishedChanges(input);
}

/** The part of a run's step the panel reads. */
export interface PanelStep {
    readonly nodeId: string;
    readonly status: string;
    readonly error: string | null;
    readonly input: unknown;
    readonly output: unknown;
}

/** Each node's newest step in a run (a loop gives one per pass; the last pass is what is shown). */
export function lastStepByNode<S extends PanelStep>(steps: readonly S[]): Record<string, S> {
    const out: Record<string, S> = {};
    for (const step of steps) out[step.nodeId] = step;
    return out;
}

/** Whether the step is the one a test failed on. */
export function stepFailed(step: Pick<PanelStep, "status"> | undefined): boolean {
    return step?.status === "failed";
}
