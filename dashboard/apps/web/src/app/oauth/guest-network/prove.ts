/**
 * The browser half of the portal's password screen. The password leaves the page
 * for one answer only: the server saying this account is not on OPAQUE. A wrong
 * password, a worker that cannot start or a broken request never sends it.
 */

import { finishPasswordLogin, startPasswordLogin } from "@/lib/chat/e2ee/password-worker-client";

export const PROOF_ROUTE = "/api/router/portal/account/proof";

export const PROBLEMS = [
    "account",
    "credentials",
    "denied",
    "expired",
    "invite",
    "limited",
    "noProof",
    "router",
    "terms",
    "useCode"
] as const;
export type Problem = (typeof PROBLEMS)[number];

export const knownProblem = (value: unknown): Problem =>
    PROBLEMS.find((one) => one === value) ?? "account";

export type Proved = { next: string } | { problem: Problem } | { legacy: true };

async function post(body: object): Promise<Record<string, unknown>> {
    const response = await fetch(PROOF_ROUTE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
    });
    return (await response.json()) as Record<string, unknown>;
}

export async function prove(
    ticket: string,
    identifier: string,
    password: string,
    accept: boolean
): Promise<Proved> {
    let started: Awaited<ReturnType<typeof startPasswordLogin>>;
    try {
        started = await startPasswordLogin(password);
    } catch {
        return { problem: "noProof" };
    }
    try {
        const step = await post({
            op: "start",
            ticket,
            identifier,
            startLoginRequest: started.startLoginRequest
        });
        if (step.problem) return { problem: knownProblem(step.problem) };
        if (step.legacy === true) return { legacy: true };
        let finished: Awaited<ReturnType<typeof finishPasswordLogin>>;
        try {
            finished = await finishPasswordLogin({
                state: started.state,
                loginResponse: step.loginResponse as string,
                password,
                userId: step.userId as string,
                ksfVersion: step.ksfVersion as 1 | 2
            });
        } catch (error) {
            const rejected = error instanceof Error && error.name === "PasswordRejectedError";
            return { problem: rejected ? "credentials" : "noProof" };
        }
        const done = await post({
            op: "finish",
            ticket,
            loginId: step.loginId,
            finishLoginRequest: finished.finishLoginRequest,
            accept
        });
        return typeof done.next === "string"
            ? { next: done.next }
            : { problem: knownProblem(done.problem) };
    } catch {
        return { problem: "router" };
    }
}
