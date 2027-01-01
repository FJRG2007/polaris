/**
 * CapRover, by the API its own panel uses: a password for a session, and one list
 * with every app in full (`src/models/AppDefinition.ts` in caprover/caprover).
 * Every answer is wrapped as `{ status, description, data }`, and a refusal comes
 * back with HTTP 200 and a status of its own.
 */

import * as plan from "./plan";
import * as http from "./http";
import { z, type ZodTypeAny } from "zod";

const DONE = 100;
/** A wrong password, a session it does not take, and too many tries. */
const REFUSED = new Set([1102, 1105, 1106, 1112, 1113]);
/** Signing in there takes a second-factor code as well. */
const CODE_NEEDED = 1114;

const wrapped = z.object({ status: z.number(), data: z.unknown() });
const apps = z.object({
    appDefinitions: http.rows(
        z.object({
            appName: z.string(),
            containerHttpPort: http.count,
            notExposeAsWebApp: http.flag,
            instanceCount: http.count,
            deployedVersion: http.count,
            envVars: http.rows(z.object({ key: z.string().min(1), value: z.string().catch("") })),
            volumes: http.rows(
                z.object({ containerPath: http.text, volumeName: http.text, hostPath: http.text })
            ),
            ports: http.rows(z.object({ containerPort: http.count, hostPort: http.count })),
            customDomain: http.rows(z.object({ publicDomain: http.text })),
            versions: http.rows(z.object({ version: http.count, deployedImageName: http.text })),
            appPushWebhook: z
                .object({ repoInfo: z.object({ repo: http.text, branch: http.text }).nullish() })
                .nullish()
                .catch(null)
        })
    )
});

/** An image CapRover built itself and kept to itself. */
const BUILT_THERE = /(^|\/)img-captain[-/]/;

export async function readCaprover(
    base: string,
    signIn: { readonly password: string; readonly code: string },
    values: Readonly<Record<string, string>>,
    reach: Pick<http.ClientOptions, "allowPrivate">
): Promise<plan.PlatformPlan> {
    const headers = { "x-namespace": "captain" };
    const opened = async <S extends ZodTypeAny>(
        answer: Promise<z.output<typeof wrapped>>,
        schema: S
    ): Promise<z.output<S>> => {
        const { status, data } = await answer;
        if (REFUSED.has(status)) throw new http.PlatformRefusal("unauthorized");
        if (status === CODE_NEEDED) throw new http.PlatformRefusal("codeNeeded");
        const read = schema.safeParse(data);
        if (status !== DONE || !read.success) throw new http.PlatformRefusal("otherServer");
        return read.data;
    };
    const { token } = await opened(
        http.platformClient(base, { ...reach, headers }).post("/api/v2/login",
            { password: signIn.password, ...(signIn.code ? { otpToken: signIn.code } : {}) }, wrapped),
        z.object({ token: z.string().min(1) })
    );
    const client = http.platformClient(base, { ...reach, headers: { ...headers, "x-captain-auth": token } });
    const { appDefinitions } = await opened(client.get("/api/v2/user/apps/appDefinitions", wrapped), apps);

    const host = new URL(base).hostname;
    const parts: plan.Part[] = [];
    const left: plan.Left[] = [];
    for (const app of appDefinitions) {
        const image =
            app.versions.find((entry) => entry.version === app.deployedVersion)?.deployedImageName || null;
        const repo = app.appPushWebhook?.repoInfo;
        const url = plan.repositoryAddress(repo?.repo);
        const own = !image || BUILT_THERE.test(image);
        if (own && !url) {
            left.push({ name: app.appName, reason: image ? "builtThere" : "noSource", detail: "" });
            continue;
        }
        const published = app.ports.find((entry) => entry.containerPort && entry.hostPort);
        parts.push({
            id: app.appName,
            name: app.appName,
            compose: {
                ...(own ? {} : { image }),
                expose: app.notExposeAsWebApp
                    ? app.ports.flatMap((entry) => entry.containerPort ?? [])
                    : [app.containerHttpPort ?? 80],
                volumes: app.volumes.flatMap((entry) =>
                    entry.containerPath
                        ? [`${entry.hostPath || entry.volumeName || ""}:${entry.containerPath}`]
                        : []
                ),
                ...((app.instanceCount ?? 1) > 1 ? { deploy: { replicas: app.instanceCount } } : {})
            },
            variables: Object.fromEntries(app.envVars.map((entry) => [entry.key, entry.value])),
            code: own && url ? { url, branch: repo?.branch || "main", directory: "", dockerfile: null } : null,
            domains: plan.hostnames(app.customDomain.map((entry) => entry.publicDomain)),
            aliases: [`srv-captain--${app.appName}`],
            published: published ? { host, port: published.hostPort as number } : null
        });
    }
    return plan.readPlan(
        [{ id: "apps", name: host, environments: [{ name: "production", parts, left }] }],
        values
    );
}
