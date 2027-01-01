/** What a session's machine printed itself: its boot and its setup script. */

import { stripAnsi } from "@/lib/log-lines";
import { machineTarget } from "./pause";
import { withContainerPorts } from "@/lib/agents/session-ports";

const LINES = 300;
const KEPT = 64 * 1024;

export async function machineConsole(sessionId: string): Promise<string> {
    const target = await machineTarget(sessionId);
    if (!target) return "";
    let text = "";
    await withContainerPorts(target.hostId, (ports) =>
        ports.logs(
            target.name,
            (chunk) => {
                // The newest end is what is read, so that is the end kept.
                text = (text + chunk.toString("utf8")).slice(-KEPT);
            },
            { tail: LINES }
        )
    );
    return stripAnsi(text.replace(/\r\n?/g, "\n"));
}
