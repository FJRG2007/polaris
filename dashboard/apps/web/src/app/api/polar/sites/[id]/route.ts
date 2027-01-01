/**
 * One of the person's sites: read it, change it (a new version, an earlier one
 * again, publish, take down) or delete it. Sharing it with anybody else needs
 * Deploy's permission, as anything put online here does.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import * as sites from "@/lib/polar/sites/service";
import { rateLimit } from "@/lib/rate-limit-service";
import { writeSite } from "@/lib/polar/sites/writer";
import { siteChangeSchema } from "@/lib/polar/sites/rules";
import { userHasManage, type SessionUser } from "@/lib/session";
import { polarAccessFor, polarCaller, polarWriter } from "@/lib/polar/access";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const STATUS = {
    not_found: 404,
    no_deploy: 403,
    too_many: 409,
    not_remixable: 403,
    confirm: 409,
    busy: 409,
    no_model: 409,
    limit: 409,
    failed: 502,
    rate_limited: 429
} as const;

function refused(error: keyof typeof STATUS): Response {
    return NextResponse.json({ error }, { status: STATUS[error] });
}

async function siteId({ params }: Params): Promise<string | null> {
    const id = z.string().uuid().safeParse((await params).id);
    return id.success ? id.data : null;
}

async function answer(user: SessionUser, id: string): Promise<Response> {
    const site = await sites.siteDetail(user.id, id, await userHasManage(user, "deploy.manage"));
    if (!site) return refused("not_found");
    return NextResponse.json({ site }, { headers: { "Cache-Control": "no-store" } });
}

export async function GET(_request: Request, context: Params): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const id = await siteId(context);
    return id ? answer(user, id) : refused("not_found");
}

export async function PATCH(request: Request, context: Params): Promise<Response> {
    const user = await polarWriter();
    if (user instanceof NextResponse) return user;
    const id = await siteId(context);
    if (!id) return refused("not_found");
    const parsed = siteChangeSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const change = parsed.data;

    let refusal: keyof typeof STATUS | null = null;
    if (change.action === "takedown") {
        refusal = await sites.takeDownSite(user.id, id);
    } else if (change.action === "publish") {
        if (change.audience !== "private" && !(await userHasManage(user, "deploy.manage"))) {
            return refused("no_deploy");
        }
        refusal = await sites.publishSite(user.id, id, change);
    } else {
        const detail = await sites.siteDetail(user.id, id, false);
        if (!detail) return refused("not_found");
        const from = change.action === "edit" ? detail.latestVersion : change.version;
        const current = await sites.versionHtml(id, from);
        if (current === null) return refused("not_found");
        if (change.action === "restore") {
            // Going back is a new version with the old page, so nothing is lost.
            const note = detail.versions.find((row) => row.version === from)?.note ?? "";
            refusal = await sites.addVersion(user.id, id, detail.latestVersion, {
                html: current,
                note
            });
        } else {
            const limited = await rateLimit(`polar-site:${user.id}`, 10, 60_000);
            if (!limited.ok) return refused("rate_limited");
            const written = await writeSite(user.id, await polarAccessFor(user.id), {
                current,
                request: change.request
            });
            if ("refusal" in written) return refused(written.refusal);
            refusal = await sites.addVersion(user.id, id, from, {
                html: written.html,
                note: change.request
            });
        }
    }
    return refusal ? refused(refusal) : answer(user, id);
}

export async function DELETE(_request: Request, context: Params): Promise<Response> {
    const user = await polarWriter();
    if (user instanceof NextResponse) return user;
    const id = await siteId(context);
    const refusal = id ? await sites.deleteSite(user.id, id) : "not_found";
    return refusal ? refused(refusal) : NextResponse.json({ ok: true });
}
