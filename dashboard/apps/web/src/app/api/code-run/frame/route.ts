/**
 * The code runner's and the page preview's frame (lib/code-run), served from a
 * network address so it carries a script policy of its own instead of
 * inheriting the page's: it needs `eval` and inline scripts, which the page's
 * policy is meant to refuse (lib/integrity/csp).
 *
 * No session and nothing of anybody's: the document is the same for everyone,
 * and the code it runs arrives later from the page that drew it. The policy's
 * `sandbox` keeps it off Polaris' origin however it is opened.
 */

import { z } from "zod";
import * as codeRun from "@/lib/code-run";

export const runtime = "nodejs";

const querySchema = z.object({
    kind: z.enum(["javascript", "python", "preview"]),
    parent: z
        .string()
        .max(512)
        .refine((value) => {
            try {
                const url = new URL(value);
                return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value;
            } catch {
                return false;
            }
        })
});

export function GET(request: Request): Response {
    const params = new URL(request.url).searchParams;
    const query = querySchema.safeParse({ kind: params.get("kind"), parent: params.get("parent") });
    if (!query.success) return new Response(null, { status: 400 });
    const { kind, parent } = query.data;
    const body = kind === "preview" ? codeRun.previewShellDocument(parent) : codeRun.runnerDocument(kind, parent);
    return new Response(body, {
        headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": codeRun.framePolicy(kind),
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "public, max-age=300"
        }
    });
}
