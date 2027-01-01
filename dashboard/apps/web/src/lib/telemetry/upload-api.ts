/**
 * The part of Sentry's web API that sentry-cli and the bundler plugins call to
 * upload source maps, so a build is pointed at Polaris by setting its address,
 * a token and nothing else.
 *
 * The token is an ordinary Polaris API key with the scope that configures apps
 * (`deploy.manage`, the one Telemetry itself asks for), and what it may upload
 * into is what its account may change on screen. The organization in an address
 * is accepted whatever it says: Polaris has no second tier there to name.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { gunzipSync } from "node:zlib";
import { grantedSubjects } from "@/lib/access/grants";
import * as sources from "@/lib/telemetry/source-maps";
import { authenticateApiKey, type ApiKeyPrincipal } from "@/lib/api-key-auth";

const assembleSchema = z.object({
    checksum: z.string().toLowerCase().regex(sources.SHA1),
    chunks: z
        .array(z.string().toLowerCase().regex(sources.SHA1))
        .min(1)
        .max(Math.ceil(sources.MAX_BUNDLE_SIZE / sources.CHUNK_SIZE) + 1),
    projects: z.array(z.string().trim().min(1).max(100)).min(1).max(20),
    version: z.string().trim().max(200).nullish(),
    dist: z.string().trim().max(200).nullish()
});

const releaseSchema = z.object({ version: z.string().trim().min(1).max(200) });

const json = (body: unknown, status = 200): Response => Response.json(body, { status });
const refuse = (status: number, detail: string): Response => json({ detail }, status);
const release = (version: string, status = 200): Response =>
    json({ version, shortVersion: version, dateCreated: new Date().toISOString(), projects: [] }, status);

/** The projects a key may upload into, by the slugs a build names. Its owner's
 *  own come first, since two accounts may use one slug. */
async function uploadTargets(principal: ApiKeyPrincipal, slugs: readonly string[]): Promise<string[]> {
    const [user, held] = await Promise.all([
        prisma.user.findUnique({ where: { id: principal.userId }, select: { isAdmin: true } }),
        grantedSubjects(principal.userId, "telemetry.project")
    ]);
    const shared = [...held].filter(([, capability]) => capability === "edit").map(([id]) => id);
    const rows = await prisma.telemetryProject.findMany({
        where: {
            slug: { in: [...slugs] },
            ...(user?.isAdmin ? {} : { OR: [{ ownerId: principal.userId }, { id: { in: shared } }] })
        },
        select: { id: true, slug: true, ownerId: true },
        orderBy: { createdAt: "asc" }
    });
    return [...new Set(slugs)].map((slug) => {
        const named = rows.filter((row) => row.slug === slug);
        const chosen = named.find((row) => row.ownerId === principal.userId) ?? named[0];
        if (!chosen) {
            throw new sources.SourceMapRefusal(`This key cannot upload to a Telemetry project named "${slug}".`);
        }
        return chosen.id;
    });
}

async function receiveChunks(request: Request, userId: string): Promise<Response> {
    const length = Number(request.headers.get("content-length") ?? 0);
    // A request is chunks plus their multipart framing.
    if (length > sources.MAX_REQUEST_SIZE + 1024 * 1024) return refuse(413, "That request is too large.");
    const form = await request.formData().catch(() => null);
    if (!form) return refuse(400, "Expected a multipart upload.");
    for (const [field, value] of form.entries()) {
        if ((field !== "file" && field !== "file_gzip") || typeof value === "string") continue;
        let bytes: Buffer = Buffer.from(await value.arrayBuffer());
        if (field === "file_gzip") {
            try {
                bytes = gunzipSync(bytes, { maxOutputLength: sources.CHUNK_SIZE });
            } catch {
                return refuse(400, "A chunk could not be decompressed.");
            }
        }
        await sources.saveChunk(userId, value.name, bytes);
    }
    return json({});
}

/** Where this request reached Polaris, which is where the client's next one
 *  has to go. */
function originOf(request: Request): string {
    const url = new URL(request.url);
    const first = (name: string) => request.headers.get(name)?.split(",")[0]?.trim();
    const protocol = first("x-forwarded-proto") ?? url.protocol.replace(":", "");
    const host = first("x-forwarded-host") ?? first("host") ?? url.host;
    return `${protocol}://${host}`;
}

export async function handleUploadApi(request: Request, path: readonly string[]): Promise<Response> {
    const principal = await authenticateApiKey(request);
    if (!principal) return refuse(401, "Use a Polaris API key as the auth token.");
    if (!principal.scopes.includes("deploy.manage")) {
        return refuse(403, "This API key needs the scope to deploy, restart and configure apps.");
    }

    const [first, org = "", ...rest] = path;
    const tail = rest.join("/");
    const method = request.method;
    try {
        if (first === "organizations" && tail === "chunk-upload") {
            if (method === "POST") return await receiveChunks(request, principal.userId);
            return json({
                url: `${originOf(request)}/api/telemetry/api/0/organizations/${encodeURIComponent(org)}/chunk-upload/`,
                chunkSize: sources.CHUNK_SIZE,
                chunksPerRequest: Math.floor(sources.MAX_REQUEST_SIZE / sources.CHUNK_SIZE),
                maxFileSize: sources.MAX_BUNDLE_SIZE,
                maxRequestSize: sources.MAX_REQUEST_SIZE,
                maxWait: 60,
                concurrency: 2,
                hashAlgorithm: "sha1",
                compression: ["gzip"],
                accept: ["release_files", "artifact_bundles"]
            });
        }
        if (first === "organizations" && tail === "artifactbundle/assemble" && method === "POST") {
            const body = assembleSchema.safeParse(await request.json().catch(() => null));
            if (!body.success) return refuse(400, "That is not an assemble request.");
            return json(
                await sources.assembleBundle({
                    userId: principal.userId,
                    projectIds: await uploadTargets(principal, body.data.projects),
                    checksum: body.data.checksum,
                    chunks: body.data.chunks,
                    release: body.data.version || null,
                    dist: body.data.dist || null
                })
            );
        }

        // Releases are not records here: they are the names events and uploads
        // carry. These answer the steps a plugin takes around an upload.
        const at = path.indexOf("releases");
        if (at !== -1) {
            const version = path[at + 1];
            const step = path[at + 2];
            if (step === "deploys") return json({}, 201);
            if (step?.startsWith("previous")) return json({});
            if (version !== undefined) return release(version);
            if (method !== "POST") return json([]);
            const body = releaseSchema.safeParse(await request.json().catch(() => null));
            return body.success ? release(body.data.version, 201) : refuse(400, "A release needs a version.");
        }
        if (first === "organizations" && tail === "repos") return json([]);
        return refuse(404, "Polaris does not serve this part of the API.");
    } catch (error) {
        if (error instanceof sources.SourceMapRefusal) return refuse(400, error.message);
        console.error("polaris: a source map upload failed:", error);
        return refuse(500, "The upload could not be stored.");
    }
}
