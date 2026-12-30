/**
 * Why a terminal did not answer the viewer, as a message key and, when the
 * terminal itself refused, its own reason. Every refusal used to read "Could not
 * reach the terminal", which named neither the cause nor what to do.
 */

export type ViewerProblem =
    | { key: "offline" | "busy" | "notFound" | "timeout" | "controlOff" | "notReady" | "failed" }
    | { key: "refused"; reason: string };

interface Answer {
    code?: string;
    envelope?: unknown;
}

interface RefusalShape {
    response?: { status?: string; error?: { code?: string; message?: string } };
    error?: { code?: string; message?: string };
}

const RELAY_CODES: Record<string, ViewerProblem["key"]> = {
    offline: "offline",
    busy: "busy",
    not_found: "notFound",
    timeout: "timeout"
};

/** The terminal's own error codes that have a plain next step. */
const TERMINAL_CODES: Record<string, ViewerProblem["key"]> = {
    local_control_disabled: "controlOff",
    bridge_unavailable: "notReady",
    transport_unavailable: "notReady",
    no_instance: "notReady"
};

/** One line of the terminal's reason, never a wall of text. */
function short(text: string): string {
    const line = text.replace(/[\r\n\t]+/g, " ").trim();
    return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

export function viewerProblem(answer: Answer): ViewerProblem {
    if (answer.code) return { key: RELAY_CODES[answer.code] ?? "failed" };
    const envelope = (answer.envelope ?? {}) as RefusalShape;
    const error = envelope.response?.error ?? envelope.error;
    if (!error) return { key: "failed" };
    const known = error.code ? TERMINAL_CODES[error.code] : undefined;
    if (known) return { key: known };
    const reason = typeof error.message === "string" ? short(error.message) : "";
    return reason ? { key: "refused", reason } : { key: "failed" };
}
