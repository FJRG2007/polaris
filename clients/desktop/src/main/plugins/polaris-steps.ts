/**
 * Sending a custom action's Polaris step (`polarisStepSchema`: run an
 * automation, or an action of Polaris's catalog) to the Polaris in use, on the
 * window's own sign-in, and reading back whether it went through.
 *
 * Polaris decides: the route (`/api/plugins/steps/run`) checks the step's
 * shape and the person's permissions on every press, so nothing kept in this
 * app's file reaches more than the person could from the screen. Each failure
 * comes back as one sentence the person can act on, and never stops the steps
 * after it - `runSteps` goes on, as Stream Deck's Multi Action does.
 *
 * Everything that touches the network is passed in, so it is tested with fakes.
 */

import { readDialTarget, type PolarisStep } from "@polaris/core/device-plugins";

export const STEP_ROUTE = "/api/plugins/steps/run";
export const DIAL_ROUTE = "/api/plugins/steps/turn";
const STEP_TIMEOUT_MS = 15_000;
/** The longest sentence from Polaris shown as it is. */
const MESSAGE_MAX = 300;

export const STEP_WORDS = {
    noServer: "Connect this app to a Polaris to run this step.",
    unreachable: "Polaris could not be reached, so this step did not run.",
    signedOut: "Sign in to Polaris in this app to run this step.",
    refused: "Polaris refused this step.",
    noDevice: "Choose the device this knob controls.",
    outdated: "This Polaris cannot run this step yet. Update it from Settings, then try again.",
    status: (status: number) => `Polaris answered with HTTP ${status}, so this step did not run.`
} as const;

export interface PolarisStepDeps {
    /** The Polaris in use, or null before one is set. */
    server(): string | null;
    /** A request on the window's own session, so its sign-in goes with it. */
    fetch(url: string, init: RequestInit): Promise<Response>;
}

/** A sentence from Polaris, kept to one plain line. */
function plain(text: string): string {
    const line = text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
    return line.length > MESSAGE_MAX ? `${line.slice(0, MESSAGE_MAX - 3)}...` : line;
}

type Posted = { readonly response: Response; readonly body: Record<string, unknown> | null; };

/** POST `body` on the window's own session, or the sentence that says why not. */
async function post(route: string, body: unknown, deps: PolarisStepDeps): Promise<Posted | string> {
    const origin = deps.server();
    if (!origin) return STEP_WORDS.noServer;
    let response: Response;
    try {
        response = await deps.fetch(`${origin}${route}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            credentials: "include",
            cache: "no-store",
            redirect: "manual",
            signal: AbortSignal.timeout(STEP_TIMEOUT_MS)
        });
    } catch {
        return STEP_WORDS.unreachable;
    }
    return { response, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
}

/** Why an answer that is not a success failed, in one sentence. */
function refusal({ response, body }: Posted): string {
    if (typeof body?.message === "string" && body.message.trim()) return plain(body.message);
    if (response.status === 401) return STEP_WORDS.signedOut;
    if (response.status === 403) return STEP_WORDS.refused;
    // An older Polaris has no such route; anything else that is not a JSON answer is a sign-in page or a proxy.
    if (response.status === 404 || response.status === 405) return STEP_WORDS.outdated;
    if (response.status >= 300 && response.status < 400) return STEP_WORDS.signedOut;
    return STEP_WORDS.status(response.status);
}

/** Send one step: true when Polaris did it, else the sentence to show. Never throws. */
export async function sendPolarisStep(step: PolarisStep, deps: PolarisStepDeps): Promise<true | string> {
    const posted = await post(STEP_ROUTE, { step }, deps);
    if (typeof posted === "string") return posted;
    return posted.response.ok && posted.body?.ok === true ? true : refusal(posted);
}

/**
 * Turn or push the knob whose saved setting is `target`. Answers Polaris'
 * reading of the device after it, or `{ ok: false, message }`. Never throws.
 */
export async function sendPolarisDial(target: unknown, ticks: number, push: boolean, deps: PolarisStepDeps): Promise<Record<string, unknown>> {
    const dial = readDialTarget(target);
    if (!dial) return { ok: false, message: STEP_WORDS.noDevice };
    const posted = await post(DIAL_ROUTE, { ...dial, ticks, ...(push ? { push: true } : {}) }, deps);
    if (typeof posted === "string") return { ok: false, message: posted };
    return posted.response.ok && posted.body?.ok === true ? posted.body : { ok: false, message: refusal(posted) };
}
