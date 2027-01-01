/**
 * What became of an `input.insert` or `input.keys`: a relay error code, the
 * terminal's own refusal because it is not letting Polaris control it, a
 * terminal too old to know the action, or done.
 */
export function insertOutcome(answer: { envelope?: unknown; code?: string }): string {
    if (answer.code) return answer.code;
    const envelope = answer.envelope as
        | { error?: { code?: string }; response?: { status?: string; error?: { code?: string } } }
        | undefined;
    // An envelope the terminal could not decode carries the error at the top.
    if (envelope?.error?.code === "invalid_request") return "unsupported";
    const response = envelope?.response;
    if (response?.status === "ok") return "inserted";
    if (response?.error?.code === "target_state_conflict") return "notTaking";
    return response?.error?.code === "local_control_disabled" ? "controlOff" : "failed";
}
