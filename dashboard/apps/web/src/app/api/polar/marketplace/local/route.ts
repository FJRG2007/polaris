/**
 * The marketplace's downloads of open-weight models, for the person asking.
 *
 * GET ?repo=<owner/name>&context=<tokens> - the repository's GGUF
 *   quantizations, and for every place this person may download to (their
 *   computers, the deployment's model servers for an administrator) the
 *   estimate of each quantization there, the one to offer first, and the
 *   downloads already under way.
 * GET ?repo=<owner/name>&progress=1 - only the downloads, polled while the
 *   dialog is open; the Hub is not asked.
 * GET ?q=<words>&sort=<order>&format=<gguf|mlx> - a search of the Hub's GGUF (or MLX) repositories, for
 *   somebody with at least one place to download to.
 * GET ?installed=1 - the repositories already downloaded somewhere this
 *   person may use, so the cards can say so, and whether they have anywhere
 *   to download to at all.
 * POST { target: { kind, id }, action: { kind: download | pause | resume | cancel, ... } }
 *   - one step, on a target from this person's own list.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import * as hf from "@/lib/polar/local-models/hf";
import { readJsonBody, refuse } from "@/lib/polar/local-models/caller";
import { hfRepo, searchHf } from "@/lib/polar/local-models/hf-service";
import { MAX_CONTEXT, MIN_CONTEXT } from "@/lib/polar/local-models/params";
import { estimateRepo, recommendQuant } from "@/lib/polar/local-models/estimate";
import {
    actOnTarget,
    downloadsFor,
    listTargets,
    targetActionSchema,
    targetRefSchema
} from "@/lib/polar/local-models/targets";

export const dynamic = "force-dynamic";

const PLANNED_CONTEXT = 8192;

const bodySchema = z.object({ target: targetRefSchema, action: targetActionSchema }).strict();

function contextOf(raw: string | null): number {
    const asked = Number(raw);
    return Number.isFinite(asked) && asked > 0
        ? Math.max(MIN_CONTEXT, Math.min(MAX_CONTEXT, Math.floor(asked)))
        : PLANNED_CONTEXT;
}

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const params = new URL(request.url).searchParams;
    const repoId = params.get("repo");
    const reading =
        params.get("installed") === "1" || (params.get("progress") === "1" && hf.isRepoId(repoId));
    const targets = await listTargets(user, !reading);
    if (params.get("installed") === "1")
        return NextResponse.json({
            repos: await installedRepos(user, targets),
            canDownload: targets.length > 0
        });
    const q = params.get("q");
    if (q !== null) {
        if (targets.length === 0) return refuse("forbidden", 403);
        const hits = await searchHf(user.id, {
            query: q,
            format: params.get("format"),
            sort: params.get("sort")
        });
        if (typeof hits === "string") return refuse(hits, hits === "rate-limited" ? 429 : 502);
        return NextResponse.json({ hits });
    }
    if (!hf.isRepoId(repoId)) return refuse("not-found", 404);
    if (params.get("progress") === "1") {
        return NextResponse.json({ targets: await downloadsFor(user, targets, repoId) });
    }
    const repo = await hfRepo(user.id, repoId, "gguf");
    if (typeof repo === "string")
        return refuse(repo, repo === "not-found" ? 404 : repo === "rate-limited" ? 429 : 502);
    const context = contextOf(params.get("context"));
    const downloads = await downloadsFor(user, targets, repo.id);
    return NextResponse.json({
        repo,
        context,
        targets: targets.map((target) => {
            const estimates = target.hardware
                ? estimateRepo(repo, target.hardware, context, target.kvCacheType)
                : [];
            return {
                kind: target.kind,
                id: target.id,
                name: target.name,
                reason: target.reason,
                measured: target.hardware !== null,
                estimates,
                recommended: recommendQuant(repo.quants, estimates),
                downloads:
                    downloads.find((entry) => entry.kind === target.kind && entry.id === target.id)
                        ?.downloads ?? []
            };
        })
    });
}

/** The repositories with a finished download on any of `targets`, lower-cased. */
async function installedRepos(
    user: { id: string },
    targets: Awaited<ReturnType<typeof listTargets>>
): Promise<string[]> {
    const repos = new Set<string>();
    const computers = targets.some((target) => target.kind === "computer")
        ? await (await import("@/lib/computers/computer-service")).listComputers(user.id)
        : [];
    for (const computer of computers) {
        for (const tag of computer.localModels?.install?.installed ?? []) {
            const read = hf.readHfRef(tag);
            if (read) repos.add(read.repo.toLowerCase());
        }
    }
    const servers = targets.filter((target) => target.kind === "server");
    if (servers.length > 0) {
        const [service, downloads] = await Promise.all([
            import("@/lib/polar/server-models/service"),
            import("@/lib/polar/local-models/downloads")
        ]);
        const engines = await service.listEngines();
        for (const server of servers) {
            const engine = engines.find((entry) => entry.serverId === server.id);
            if (!engine) continue;
            for (const entry of await downloads.downloadsOn(engine.id))
                if (entry.phase === "done") repos.add(entry.repo.toLowerCase());
        }
    }
    return [...repos];
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return refuse("forbidden", 403);
    const raw = await readJsonBody(request, user.id, "marketplace");
    if (raw instanceof NextResponse) return raw;
    const body = bodySchema.safeParse(raw);
    if (!body.success) return refuse("invalid", 400);
    try {
        const refusal = await actOnTarget(user, body.data.target, body.data.action);
        if (refusal)
            return refuse(
                refusal,
                refusal === "forbidden" ? 403 : refusal === "rate-limited" ? 429 : 409
            );
        return NextResponse.json({});
    } catch (error) {
        console.error("polar: a marketplace download step failed:", error);
        return refuse("unavailable", 502);
    }
}
