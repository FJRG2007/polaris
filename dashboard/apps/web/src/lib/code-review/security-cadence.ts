/**
 * Scheduled security analysis, as a cadence a person picks. Pure and safe for a
 * client component: the schedule itself is an ordinary repository session
 * schedule (`lib/agents/session-schedules.ts`), recognized by its prompt's first
 * line, so it fires through the same claim-then-start path, once per period.
 */

export const SECURITY_CADENCES = ["daily", "weekly", "monthly"] as const;
export type SecurityCadence = (typeof SECURITY_CADENCES)[number];

/** Off, or how often. */
export type SecurityChoice = SecurityCadence | "off";

/** Quiet hours on the server's clock, so nothing starts in the middle of the day. */
export const SECURITY_CRON: Record<SecurityCadence, string> = {
    daily: "0 3 * * *",
    weekly: "0 3 * * 1",
    monthly: "0 3 1 * *"
};

/** First line of the prompt; what marks a schedule as this one. */
export const SECURITY_MARKER = "[Polaris security analysis]";

/** The title of the one issue the findings go to, reused period after period. */
export const SECURITY_ISSUE_TITLE = "Security analysis";

export const SECURITY_PROMPT = `${SECURITY_MARKER}
Review this repository's default branch for security problems. Do not change code and do not push.
Look at: dependencies with known vulnerabilities, secrets committed to the tree, injection and unsafe deserialization, missing authorization checks, unsafe workflow permissions and Dockerfile or shell hazards.
Report at most 10 findings, most severe first, each with a severity (critical, high, medium, low), the file and line, and the fix. Never write a secret's value in the report; name where it is.
Write the report as one GitHub issue titled "${SECURITY_ISSUE_TITLE}" with the label "security". If an open issue with that title exists, update it instead of opening another. If nothing is found, say so in a one-line comment on it.`;

export function isSecurityPrompt(prompt: string): boolean {
    return prompt.trimStart().startsWith(SECURITY_MARKER);
}

/** The cadence a cron expression is one of ours for, or null for any other. */
export function cadenceOfCron(cron: string): SecurityCadence | null {
    const found = SECURITY_CADENCES.find((cadence) => SECURITY_CRON[cadence] === cron.trim());
    return found ?? null;
}

/**
 * What a repository's security schedule amounts to as a choice. A schedule that
 * is off, or on a cron this screen did not write, reads as the closest honest
 * answer: off for the first, null (custom) for the second.
 */
export function choiceOf(
    schedule: { schedule: string; enabled: boolean } | null
): SecurityChoice | null {
    if (!schedule || !schedule.enabled) return "off";
    return cadenceOfCron(schedule.schedule);
}
