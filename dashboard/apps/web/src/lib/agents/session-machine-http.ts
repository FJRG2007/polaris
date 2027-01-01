/** The session machine's routes: the shared key, scope and budget, and what each
 *  refusal is called over HTTP. */

import {
    SessionApiRefusal,
    sessionApiRoute,
    sessionFor,
    type SessionRouteContext
} from "./session-api-http";
import type { SessionView } from "./session-service";
import { SessionMachineError, type MachineProblem } from "./session-machine";

// i18n-ignore: API status bodies read by programs, in English like the rest of the API
const ANSWERS: Record<MachineProblem, [number, string]> = {
    unavailable: [409, "This session is not running in a container of this Polaris."],
    badPath: [400, "path: not a path this can use."],
    noFolder: [400, "cwd: there is no such folder."],
    notFound: [404, "Nothing with that name on this session's machine."],
    notAFile: [409, "That is a folder, not a file."],
    notAFolder: [409, "That is a file, not a folder."],
    protected: [409, "The checkout itself cannot be removed."],
    failed: [502, "The session's machine did not do that. Try again."]
};

/** Commands and files are what a program does many of, so they are held to the
 *  key's overall budget and not to the smaller one for changes. */
export function sessionMachineRoute(
    handler: (context: SessionRouteContext, session: SessionView) => Promise<Response>
) {
    return sessionApiRoute("agents.manage", false, async (context) => {
        const session = await sessionFor(context);
        try {
            return await handler(context, session);
        } catch (caught) {
            if (!(caught instanceof SessionMachineError)) throw caught;
            const [status, message] = ANSWERS[caught.problem];
            throw new SessionApiRefusal(status, message);
        }
    });
}
