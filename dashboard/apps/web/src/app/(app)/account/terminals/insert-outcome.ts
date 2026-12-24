/**
 * What became of an `input.insert`: a relay error code, the terminal's own
 * refusal because it is not letting Polaris control it, or done.
 */
export function insertOutcome(answer: { envelope?: unknown; code?: string }): string {
    if (answer.code) return answer.code;
    const response = (answer.envelope as { response?: { status?: string; error?: { code?: string } } } | undefined)?.response;
    if (response?.status === "ok") return "inserted";
    return response?.error?.code === "local_control_disabled" ? "controlOff" : "failed";
}
