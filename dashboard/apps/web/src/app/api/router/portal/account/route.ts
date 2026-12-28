/**
 * Proving an account for a guest network, on Polaris's own HTTPS address. The
 * link comes from the guest page with a signed ticket naming the network and the
 * device; what comes of it is network access for that device and nothing else -
 * no session, no cookie, nothing that opens Polaris in this browser.
 *
 * First offered: a QR and a short code, answered on a device already signed in
 * (`lib/router/portal/device-request`), which works even with this sheet closed.
 * Otherwise the password, then an authenticator code or a number picked on a
 * signed-in device. Never a passkey: a captive sheet cannot run one. Server
 * rendered with no script, so waiting is the page reloading itself.
 *
 * Plain HTTP, and any hostname that is not the dashboard's, answers 404.
 */

import QRCode from "qrcode";
import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { describeDevice } from "@polaris/core";
import { clientIp } from "@/lib/request-context";
import { guardedUser } from "@/lib/session";
import {
    afterIdentified,
    allowed,
    portalClient,
    secureHost
} from "@/lib/router/portal/request";
import { askSignedInDevices } from "@/lib/device-approval";
import { attemptLimits } from "@/lib/router/portal/vouchers";
import { accountSubmitSchema } from "@/lib/router/portal/schema";
import { PASSWORD_PAGE } from "@/lib/router/portal/hotspot";
import { edgeSource } from "@/lib/router/equipment/inform/source";
import { SIGN_IN_PATH } from "@/lib/router/portal/hotspot";
import { collectDeviceApproval } from "@/lib/mobile/sign-in-approval";
import { formatUserCode } from "@/lib/device-code";
import {
    createDeviceRequest,
    DEVICE_REQUEST_MS,
    deviceRequestState
} from "@/lib/router/portal/device-request";
import {
    identifyByPassword,
    needsKeyToApprove,
    secondFactorMatches
} from "@/lib/router/portal/identify";
import {
    grantReturn,
    openPortalState,
    PortalRefusal,
    portalView,
    readTicket,
    sealPortalState,
    termsDigest
} from "@/lib/router/portal/service";
import type { PortalState, PortalTicket } from "@/lib/router/portal/tokens";
import {
    portalLanguage,
    renderApprovalPage,
    renderConnectedPage,
    renderDevicePage,
    renderExpiredPage,
    renderReturnPage,
    renderSecondStepPage,
    renderSignInPage,
    type PortalLanguage,
    type PortalProblem
} from "@/lib/router/portal/pages";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEADERS = {
    "cache-control": "no-store",
    "content-type": "text/html; charset=utf-8",
    "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    "x-frame-options": "DENY",
    // Not "no-referrer": that would blank the Origin the form post is checked by.
    "referrer-policy": "same-origin"
};

const APPROVAL_MS = 2 * 60_000;
const WINDOW_MS = 10 * 60_000;

const notFound = () =>
    new NextResponse(null, { status: 404, headers: { "cache-control": "no-store" } });
const html = (body: string, status = 200) => new NextResponse(body, { status, headers: HEADERS });

interface Open {
    readonly ticket: PortalTicket;
    readonly view: NonNullable<Awaited<ReturnType<typeof portalView>>>;
    readonly token: string;
    readonly host: string;
    readonly language: PortalLanguage;
}

/** What a ticket opens: the network it names, or null when it no longer does. */
async function opened(token: string, host: string, language: PortalLanguage): Promise<Open | null> {
    const ticket = await readTicket(token);
    const view = ticket ? await portalView(ticket.r, ticket.n) : null;
    return ticket && view ? { ticket, view, token, host, language } : null;
}

const address = (query: Record<string, string>) => `${SIGN_IN_PATH}?${new URLSearchParams(query)}`;

const back = async (language: PortalLanguage, to: Promise<string>) =>
    html(renderReturnPage(language, await to));

const identifierOf = (ticket: PortalTicket, nonce: string) =>
    `portal:${ticket.r}:${ticket.n}:${ticket.mac}:${nonce}`;

/** A state this server sealed for this same device, or null. */
async function stateFor<K extends PortalState["kind"]>(
    open: Open,
    sealed: string,
    kind: K
): Promise<Extract<PortalState, { kind: K }> | null> {
    const state = await openPortalState(sealed);
    const { ticket } = open;
    if (!state || state.kind !== kind) return null;
    if (state.r !== ticket.r || state.n !== ticket.n || state.mac !== ticket.mac) return null;
    return state as Extract<PortalState, { kind: K }>;
}

/** The password screen is a page of its own: it runs the OPAQUE proof in the browser. */
const passwordPage = (open: Open, problem: PortalProblem) =>
    new NextResponse(null, {
        status: 303,
        headers: {
            "cache-control": "no-store",
            location: `${PASSWORD_PAGE}?${new URLSearchParams({ t: open.token, ...(problem ? { p: problem } : {}) })}`
        }
    });

const secondStepPage = (
    open: Open,
    step: string,
    second: { code: boolean; approval: boolean },
    problem: PortalProblem = null,
    status = 200
) =>
    html(
        renderSecondStepPage({
            language: open.language,
            name: open.view.name,
            ticket: open.token,
            step,
            code: second.code,
            approval: second.approval,
            problem
        }),
        status
    );

async function devicePage(open: Open, code: string, sealed: string): Promise<Response> {
    const url = `https://${open.host}/account/join-network?code=${code}`;
    const qr = await QRCode.toString(url, { type: "svg", margin: 2 });
    return html(
        renderDevicePage({
            language: open.language,
            name: open.view.name,
            qr,
            code: formatUserCode(code),
            address: `${open.host}/account/scan`,
            refresh: address({ t: open.token, w: sealed }),
            passwordUrl: address({ t: open.token, m: "password" })
        })
    );
}

/** The first screen with no session: a new code, then the same page reloading. */
async function newDeviceCode(open: Open, request: Request): Promise<Response> {
    const { ticket } = open;
    const source = edgeSource(request.headers);
    const fine = await allowed([
        { key: `portal:device:mac:${ticket.r}:${ticket.n}:${ticket.mac}`, limit: 10, windowMs: WINDOW_MS },
        { key: `portal:device:ip:${source ?? "unknown"}`, limit: 60, windowMs: WINDOW_MS }
    ]);
    if (!fine) return passwordPage(open, "limited");
    const agent = request.headers.get("user-agent");
    const made = await createDeviceRequest(ticket, {
        device: agent ? describeDevice(agent) : null,
        ip: (await clientIp()) ?? source,
        userAgent: agent
    });
    const sealed = await sealPortalState(
        { kind: "device", r: ticket.r, n: ticket.n, mac: ticket.mac, ...made },
        DEVICE_REQUEST_MS
    );
    // Moved to an address that carries the code, so a reload shows the same one.
    return new NextResponse(null, {
        status: 303,
        headers: { "cache-control": "no-store", location: address({ t: open.token, w: sealed }) }
    });
}

/** How the thing this page is waiting on stands. */
async function waitingOn(open: Open, sealed: string): Promise<Response> {
    const { ticket, language } = open;
    const expired = () => html(renderExpiredPage(language), 400);
    const device = await stateFor(open, sealed, "device");
    if (device) {
        const state = await deviceRequestState(device.id, ticket);
        if (state.state === "pending") return devicePage(open, device.code, sealed);
        if (state.state === "connected") return html(renderConnectedPage(language, ticket.dst));
        if (state.state === "granted") return back(language, grantReturn(ticket, state.userId));
        return passwordPage(open, state.state === "denied" ? "denied" : "expired");
    }
    const step = await stateFor(open, sealed, "step");
    if (step) return secondStepPage(open, sealed, step);
    const approval = await stateFor(open, sealed, "approval");
    if (!approval) return expired();
    const collected = await collectDeviceApproval(
        identifierOf(ticket, approval.nonce),
        approval.id,
        approval.purpose
    );
    if (collected.state === "pending")
        return html(
            renderApprovalPage({
                language,
                name: open.view.name,
                number: approval.number,
                refresh: address({ t: open.token, w: sealed }),
                passwordUrl: address({ t: open.token, m: "password" })
            })
        );
    if (collected.state !== "approved")
        return passwordPage(open, collected.state === "denied" ? "denied" : "expired");
    if (approval.terms !== termsDigest(open.view.config.terms)) return passwordPage(open, "terms");
    return back(language, grantReturn(ticket, collected.userId));
}

export async function GET(request: Request): Promise<Response> {
    const host = await secureHost(request.headers);
    if (!host) return notFound();
    const language = portalLanguage(request.headers.get("accept-language"));
    const query = new URL(request.url).searchParams;
    const open = await opened((query.get("t") ?? "").slice(0, 3000), host, language);
    if (!open) return html(renderExpiredPage(language), 400);
    try {
        const sealed = query.get("w");
        if (sealed) return await waitingOn(open, sealed.slice(0, 3000));
        if (query.get("m") === "password") return passwordPage(open, null);
        const user = await guardedUser({ touch: false });
        // A browser already signed in only confirms; one that is not stays that way.
        if (!user || user.viewingAs) return await newDeviceCode(open, request);
        const { name, config } = open.view;
        // One button, nothing to type: a link somebody else made for their own device
        // must not spend this account's session just by being opened.
        return html(
            renderSignInPage({
                language,
                name,
                config,
                ticket: open.token,
                problem: null,
                signedIn: user.name
            })
        );
    } catch (error) {
        return failed(open, error);
    }
}

function failed(open: Open, error: unknown): Response {
    if (error instanceof PortalRefusal) {
        if (error.code === "gone" || error.code === "mode") return notFound();
        return passwordPage(open, error.code);
    }
    console.error("polaris: the portal sign-in page could not answer:", error);
    return passwordPage(open, "router");
}

export async function POST(request: Request): Promise<Response> {
    const host = await secureHost(request.headers);
    if (!host || request.headers.get("origin") !== `https://${host}`) return notFound();
    const language = portalLanguage(request.headers.get("accept-language"));
    const form: Record<string, string> = {};
    for (const [key, value] of await request.formData().catch(() => new FormData()))
        if (typeof value === "string") form[key] = value.slice(0, 4000);
    const open = await opened(form.ticket ?? "", host, language);
    if (!open) return html(renderExpiredPage(language), 400);
    const parsed = accountSubmitSchema.safeParse(form);
    if (!parsed.success) return passwordPage(open, "account");
    try {
        return await submitted(open, request, parsed.data);
    } catch (error) {
        return failed(open, error);
    }
}

async function submitted(
    open: Open,
    request: Request,
    input: ReturnType<typeof accountSubmitSchema.parse>
): Promise<Response> {
    const { ticket, view, token, language } = open;
    const source = edgeSource(request.headers) ?? "unknown";
    if (!(await allowed(attemptLimits("account", source, ticket))))
        return passwordPage(open, "limited");
    const terms = termsDigest(view.config.terms);
    const refusedTerms = (accept: string | undefined) => view.config.terms !== "" && accept !== "on";

    if (input.action === "session") {
        const user = await guardedUser();
        if (!user || user.viewingAs) return html(renderExpiredPage(language), 400);
        if (refusedTerms(input.accept))
            return html(
                renderSignInPage({
                    language,
                    name: view.name,
                    config: view.config,
                    ticket: token,
                    problem: "terms",
                    signedIn: user.name
                }),
                400
            );
        return back(language, grantReturn(ticket, user.id));
    }

    if (input.action === "password") {
        if (refusedTerms(input.accept)) return passwordPage(open, "terms");
        const named = createHash("sha256").update(input.identifier.toLowerCase()).digest("hex");
        if (!(await allowed([{ key: `portal:password:${named}`, limit: 8, windowMs: WINDOW_MS }])))
            return passwordPage(open, "limited");
        const who = await identifyByPassword(
            input.identifier,
            input.password,
            await portalClient(request.headers),
            ticket.r
        );
        const next = await afterIdentified(ticket, terms, who);
        if (next.kind === "refused") return passwordPage(open, next.problem);
        if (next.kind === "grant") return back(language, Promise.resolve(next.url));
        return secondStepPage(open, next.sealed, next.second);
    }

    const step = await stateFor(open, input.step, "step");
    if (!step || step.terms !== terms) return passwordPage(open, "expired");

    if (input.action === "code") {
        const again = (problem: PortalProblem, status: number) =>
            secondStepPage(open, input.step, step, problem, status);
        if (!step.code) return passwordPage(open, "expired");
        if (!(await allowed([{ key: `portal:code:${step.user}`, limit: 5, windowMs: WINDOW_MS }])))
            return again("limited", 429);
        if (!(await secondFactorMatches(step.user, input.code))) return again("badFactor", 400);
        return back(language, grantReturn(ticket, step.user));
    }

    const bound = { r: ticket.r, n: ticket.n, mac: ticket.mac };
    if (!step.approval) return passwordPage(open, "expired");
    // A key-only account is answered by a device signed in with a key, not the phone app.
    const purpose = (await needsKeyToApprove(step.user)) ? "portal-web" : "portal";
    const nonce = randomBytes(18).toString("base64url");
    const asked = await askSignedInDevices({
        userId: step.user,
        identifier: identifierOf(ticket, nonce),
        purpose,
        ip: source === "unknown" ? null : source,
        userAgent: request.headers.get("user-agent")
    });
    if (!asked.ok) return passwordPage(open, "limited");
    const sealed = await sealPortalState(
        { kind: "approval", ...bound, id: asked.id, number: asked.matchNumber, nonce, purpose, terms },
        APPROVAL_MS
    );
    return new NextResponse(null, {
        status: 303,
        headers: { "cache-control": "no-store", location: address({ t: token, w: sealed }) }
    });
}
