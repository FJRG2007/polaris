import { describe, expect, it } from "vitest";
import { sendPolarisStep, STEP_ROUTE, STEP_WORDS, type PolarisStepDeps } from "@/main/plugins/polaris-steps";

const step = { kind: "action" as const, action: "chat.send", options: { text: "hi" }, label: "" };

function deps(answer: Response | Error, server: string | null = "https://polaris.example"): PolarisStepDeps & { sent: { url: string; init: RequestInit; }[]; } {
    const sent: { url: string; init: RequestInit; }[] = [];
    return {
        sent,
        server: () => server,
        fetch: async (url, init) => {
            sent.push({ url, init });
            if (answer instanceof Error) throw answer;
            return answer;
        }
    };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("sending a Polaris step", () => {
    it("posts the step as JSON on the window's sign-in and reads a yes", async () => {
        const fake = deps(json({ ok: true }));
        expect(await sendPolarisStep(step, fake)).toBe(true);
        expect(fake.sent[0]!.url).toBe(`https://polaris.example${STEP_ROUTE}`);
        expect(fake.sent[0]!.init).toMatchObject({ method: "POST", credentials: "include", headers: { "content-type": "application/json" } });
        expect(JSON.parse(String(fake.sent[0]!.init.body))).toEqual({ step });
    });

    it("shows Polaris's own sentence, on one line", async () => {
        expect(await sendPolarisStep(step, deps(json({ ok: false, message: "You cannot do this\nin Polaris." }, 422)))).toBe("You cannot do this in Polaris.");
    });

    it("says what to do when it cannot run it", async () => {
        expect(await sendPolarisStep(step, deps(json({}), null))).toBe(STEP_WORDS.noServer);
        expect(await sendPolarisStep(step, deps(new TypeError("net::ERR_INTERNET_DISCONNECTED")))).toBe(STEP_WORDS.unreachable);
        expect(await sendPolarisStep(step, deps(json({ error: "x" }, 401)))).toBe(STEP_WORDS.signedOut);
        expect(await sendPolarisStep(step, deps(new Response("<html>", { status: 307 })))).toBe(STEP_WORDS.signedOut);
        expect(await sendPolarisStep(step, deps(json({ ok: false, error: "refused" }, 403)))).toBe(STEP_WORDS.refused);
        expect(await sendPolarisStep(step, deps(new Response("Not found", { status: 404 })))).toBe(STEP_WORDS.outdated);
        expect(await sendPolarisStep(step, deps(new Response("", { status: 502 })))).toBe(STEP_WORDS.status(502));
        // A 200 that is not a yes is not taken for one.
        expect(await sendPolarisStep(step, deps(new Response("<html>sign in</html>", { status: 200 })))).toBe(STEP_WORDS.status(200));
    });
});
