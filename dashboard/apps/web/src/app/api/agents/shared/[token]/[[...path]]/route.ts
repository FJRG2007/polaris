// A shared link to one port of a Code session's preview. Public on purpose: the
// token in the path is the access, and no Polaris session is ever read here.
import { clientIp } from "@/lib/request-context";
import * as share from "@/lib/agents/machine/share";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { PreviewError } from "@/lib/agents/session-preview";
import { proxyShared, SHARED_SANDBOX } from "@/lib/agents/session-preview-shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ token: string; path?: string[] }> };

const HEADERS = {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex, nofollow"
};
/** The password form's own bytes: a field and nothing else. */
const FORM_MOST = 4_096;
const TRIES_WINDOW_MS = 15 * 60_000;

function plain(status: number, text: string): Response {
    return new Response(text, {
        status,
        headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8", "content-security-policy": SHARED_SANDBOX }
    });
}

const escape = (text: string) =>
    text.replace(/[&<>"]/g, (one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[one]!);

function redirect(location: string): Response {
    return new Response(null, { status: 303, headers: { ...HEADERS, location } });
}

/** Polaris's own page, with no script: a password and a button. */
async function passwordPage(status: number, action: string, refusal?: string): Promise<Response> {
    const t = await getTranslations("polar");
    const title = escape(t("machine.share.visitor.title"));
    const html = [
        `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`,
        `<meta name="color-scheme" content="light dark"><title>${title}</title></head>`,
        `<body style="font-family:system-ui,sans-serif;max-width:20rem;margin:4rem auto;padding:0 1rem;line-height:1.5">`,
        `<h1 style="font-size:1.25rem">${title}</h1>`,
        refusal ? `<p role="alert">${escape(refusal)}</p>` : "",
        `<form method="post" action="${escape(action)}"><label>${escape(t("machine.share.password"))}`,
        `<input name="password" type="password" required autofocus maxlength="${share.SHARE_PASSWORD_MAX}" style="display:block;box-sizing:border-box;width:100%;font:inherit;padding:.5rem;margin:.25rem 0 .75rem"></label>`,
        `<button type="submit" style="font:inherit;padding:.5rem 1rem">${escape(t("machine.share.visitor.open"))}</button></form></body></html>`
    ].join("");
    return new Response(html, {
        status,
        headers: {
            ...HEADERS,
            "content-type": "text/html; charset=utf-8",
            "content-security-policy":
                "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"
        }
    });
}

async function unlock(request: Request, open: share.OpenShare, base: string): Promise<Response> {
    const t = await getTranslations("polar");
    const ip = (await clientIp()) ?? "unknown";
    // Per visitor, and in all, so many addresses cannot guess together.
    for (const [key, most] of [
        [`agent-share:${open.id}:${ip}`, 10],
        [`agent-share:${open.id}`, 200]
    ] as const) {
        if (!(await rateLimit(key, most, TRIES_WINDOW_MS)).ok)
            return passwordPage(429, `${base}/`, t("machine.share.visitor.tooMany"));
    }
    if (Number(request.headers.get("content-length") ?? Infinity) > FORM_MOST) return plain(413, "");
    const form = await request.formData().catch(() => null);
    const password = form?.get("password");
    if (typeof password !== "string" || !(await share.sharePasswordMatches(open, password)))
        return passwordPage(403, `${base}/`, t("machine.share.visitor.wrong"));
    return redirect(`${base}/${share.unlockGrant(open)}/`);
}

async function handle(request: Request, context: Context): Promise<Response> {
    const { token, path = [] } = await context.params;
    const t = await getTranslations("polar");
    const open = await share.openShare(token);
    if (!open) return plain(404, t("machine.share.visitor.unavailable"));
    const base = `${share.SHARE_ROOT}/${token}`;
    const url = new URL(request.url);
    const grant = path[0];

    if (!grant) {
        if (!open.passwordHash) return redirect(`${base}/${share.OPEN_GRANT}/`);
        if (request.method === "POST") return unlock(request, open, base);
        return passwordPage(200, `${base}/`);
    }
    if (!share.grantOpens(open, grant)) return redirect(`${base}/`);

    const prefix = `${base}/${grant}`;
    // The page's relative addresses resolve under the prefix only with its slash.
    if (url.pathname === prefix) return redirect(`${prefix}/${url.search}`);
    if (!url.pathname.startsWith(`${prefix}/`)) return plain(404, t("machine.share.visitor.unavailable"));

    try {
        const answer = await proxyShared({
            sessionId: open.sessionId,
            port: open.port,
            prefix,
            pathname: url.pathname,
            search: url.search,
            method: request.method,
            headers: request.headers,
            body: request.body,
            signal: request.signal
        });
        return answer === "paused" ? plain(503, t("machine.share.visitor.paused")) : answer;
    } catch (error) {
        const failure = error instanceof PreviewError ? error.failure : "unreachable";
        if (failure === "unreachable") console.error(`[agent-share] ${open.id}:`, error);
        return plain(failure === "slow" ? 504 : 502, t("machine.share.visitor.down"));
    }
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as HEAD, handle as OPTIONS };
