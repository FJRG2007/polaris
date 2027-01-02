/**
 * Copies of a session's machine asked for with a key: each is a new session of
 * the same agent and repository, started on a saved image of the machine with
 * its own task. The conversation stays behind. The image holds the machine's
 * own files, not the checkout or the agent's home, which are mounted: the work
 * that was not pushed is packed apart and put into each copy's checkout
 * (`session-carry`), and nothing else of either goes.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { afterResponse } from "@/lib/after-response";
import * as saved from "./machine/saved";
import * as carried from "./session-carry";
import { runInSession } from "./session-runtime";
import { forkBaseRef } from "./session-fork";
import * as sessions from "./session-service";
import { startingFrom } from "./machine/saved-image";
import { startAgentSession, type KeyCaller } from "./session-api";

// i18n-ignore: answers read by programs, in English like the rest of the API
const REFUSED: Record<saved.SaveRefusal, string> = {
    unsupported: "This server cannot save a session's machine.",
    gone: "This session has no machine to copy.",
    full: "As many saved machines as this Polaris keeps. Delete one first.",
    duplicate: "A copy of this machine is already being made."
};

/** Answers once the copies are accepted: saving and starting take minutes, and
 *  what fails after that is said on the session they are copied from. */
export async function copySessionMachine(
    caller: KeyCaller,
    session: sessions.SessionView,
    input: { readonly count: number; readonly prompt: string }
): Promise<void> {
    if (!session.repoId)
        throw new sessions.SessionRefusal("A session with no repository cannot be copied.");
    // A copy starts on this box, and a saved image lives where it was made.
    if (session.hostId)
        throw new sessions.SessionRefusal(
            "This session runs on another server; copy it from its screen."
        );
    const prepared = await saved.prepareSave(caller.userId, session.id, "copy", true);
    if ("refusal" in prepared) throw new sessions.SessionRefusal(REFUSED[prepared.refusal]);
    // Before the save, which takes minutes the session may not last.
    const work =
        core.isSessionOver(session.state) && session.work?.state !== "kept"
            ? null
            : await carried.packWork(session.id, runInSession);
    afterResponse(async () => {
        const say = (text: string) =>
            sessions.addSessionMessage(session.id, "system", text).catch(() => undefined);
        if (!(await prepared.run())) return say("The machine could not be saved to be copied.");
        if (work && "problem" in work) await say(carried.CARRY_PROBLEMS[work.problem]);
        for (let made = 0; made < input.count; made += 1) {
            try {
                await startingFrom(
                    prepared.id,
                    () =>
                        startAgentSession(caller, {
                            repo: session.repoFullName,
                            title: session.title,
                            prompt: input.prompt,
                            agent: session.cli,
                            baseRef: forkBaseRef(session)
                        }),
                    // Waiting before the copy boots, however quick its checkout.
                    async (id) => {
                        if (!work || !("pack" in work)) return;
                        await carried.stageWork(id, work.pack).catch(async (error: unknown) => {
                            console.error(`[agent-session] ${id}: its work was not kept:`, error);
                            await sessions
                                .addSessionMessage(id, "system", carried.CARRY_PROBLEMS.failed)
                                .catch(() => undefined);
                        });
                    }
                );
            } catch (error) {
                console.error(`[agent-machine] ${session.id}: a copy did not start:`, error);
                await say("A copy of this session did not start.");
            }
        }
    });
}
