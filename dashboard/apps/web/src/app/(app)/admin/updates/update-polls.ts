/**
 * What the Update card in Settings asks again on a timer, asked through a route (see
 * `lib/poll-route`): the screen stays open across Polaris updates, and an action
 * asked on a timer failed after every one until a reload. It answers exactly
 * what the action it replaces answers.
 */

import { readPoll } from "@/lib/poll-fetch";
import type * as actions from "./actions";

type Answer<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

export const updateStatus = (force: boolean, signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.checkUpdatesAction>>(
        "/api/admin/settings/update-status",
        { force: String(force) },
        signal
    );

/** What the update on offer carries, up to the build the card shows. */
export const availableChangelog = (offered: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.updateChangelogAction>>(
        "/api/admin/settings/update-changelog",
        { kind: "available", offered },
        signal
    );

/** What the update already installed changed. */
export const installedChangelog = (signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.installedChangelogAction>>(
        "/api/admin/settings/update-changelog",
        { kind: "installed" },
        signal
    );
