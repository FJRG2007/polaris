/**
 * What a starting agent session asks again on a timer, asked through a route (see
 * `lib/poll-route`): the screen stays open across Polaris updates, and an action
 * asked on a timer failed after every one until a reload. Each answers exactly
 * what the action it replaces answers.
 */

import { readPoll } from "@/lib/poll-fetch";
import type * as actions from "./actions";

type Answer<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

export const sessionScreen = (sessionId: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.sessionScreenAction>>(
        "/api/agents/sessions/screen",
        { sessionId },
        signal
    );

export const sessionChoices = (signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.sessionChoicesAction>>(
        "/api/agents/sessions/choices",
        {},
        signal
    );

export const sessionChanges = (
    input: Parameters<typeof actions.sessionChangesAction>[0],
    signal?: AbortSignal
) =>
    readPoll<Answer<typeof actions.sessionChangesAction>>(
        "/api/agents/sessions/changes",
        { input: JSON.stringify(input) },
        signal
    );

export const sessionResumable = (sessionId: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.sessionResumableAction>>(
        "/api/agents/sessions/resumable",
        { sessionId },
        signal
    );

export const sessionHistory = (
    input: Parameters<typeof actions.sessionHistoryAction>[0],
    signal?: AbortSignal
) =>
    readPoll<Answer<typeof actions.sessionHistoryAction>>(
        "/api/agents/sessions/history",
        { input: JSON.stringify(input) },
        signal
    );

export const sessionFiles = (sessionId: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.sessionFilesAction>>(
        "/api/agents/sessions/files",
        { sessionId },
        signal
    );

export const sessionPreview = (sessionId: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.sessionPreviewAction>>(
        "/api/agents/sessions/preview",
        { sessionId },
        signal
    );

export const sessionFile = (
    input: Parameters<typeof actions.sessionFileAction>[0],
    signal?: AbortSignal
) =>
    readPoll<Answer<typeof actions.sessionFileAction>>(
        "/api/agents/sessions/file",
        { input: JSON.stringify(input) },
        signal
    );

export const sessionArtifacts = (sessionId: string, capture: boolean, signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.sessionArtifactsAction>>(
        "/api/agents/sessions/artifacts",
        { sessionId, capture: capture ? "1" : "0" },
        signal
    );

export const sessionArtifact = (artifactId: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.sessionArtifactAction>>(
        "/api/agents/sessions/artifact",
        { artifactId },
        signal
    );

export const sessionDiff = (input: { sessionId: string; path: string }, signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.sessionFileDiffAction>>(
        "/api/agents/sessions/diff",
        { input: JSON.stringify(input) },
        signal
    );
