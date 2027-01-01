/**
 * `polaris.yaml`: what a repository says about how its service is built, started and
 * what it runs on a schedule. This module only reads and writes the text; `repo-config`
 * puts it to work on each deploy.
 *
 * Strict on purpose. A setting misspelled in a file is otherwise a setting somebody
 * believes in and nothing applies, so an unknown one is refused by name.
 */

import { z } from "zod";
import { parse, stringify } from "yaml";
import { preDeployCommandSchema } from "./release-steps-schema";
import { serviceCronInputSchema, type ServiceCronInput } from "@polaris/core";

export const REPO_FILE = "polaris.yaml";
const MAX_BYTES = 64 * 1024;
const MAX_JOBS = 50;

const command = z
    .string()
    .trim()
    .min(1)
    .max(2000)
    // eslint-disable-next-line no-control-regex
    .regex(/^[^\u0000-\u001f\u007f]*$/, "Keep it on one line");
/** Inside the repository: no way out of it, no absolute address. */
const path = z
    .string()
    .trim()
    .min(1)
    .max(300)
    .regex(/^[\w@.+\- /]+$/, "Use a path inside the repository")
    .refine(
        (value) => !value.startsWith("/") && !value.split("/").includes(".."),
        "Use a path inside the repository"
    );
/** Quoted into a shell line, so nothing that could end the quote. */
const webPath = z
    .string()
    .trim()
    .max(500)
    .regex(/^\/[\w\-./~%?&=:+,@]*$/, "Start it with / and leave out spaces and quotes");

const jobSchema = z
    .object({
        name: z.string(),
        schedule: z.string(),
        timezone: z.string().optional(),
        run: z.string().optional(),
        path: webPath.optional(),
        timeout: z.number().optional(),
        attempts: z.number().optional()
    })
    .strict()
    .refine((job) => (job.run === undefined) !== (job.path === undefined), {
        message: "Give it either run or path"
    });

const fileSchema = z
    .object({
        build: z
            .object({
                install: command.optional(),
                command: command.optional(),
                start: command.optional(),
                output: path.optional(),
                dockerfile: path.optional()
            })
            .strict()
            .optional(),
        deploy: z
            .object({
                before: preDeployCommandSchema.optional(),
                health: webPath.pipe(z.string().max(200)).optional()
            })
            .strict()
            .optional(),
        jobs: z.array(jobSchema).max(MAX_JOBS).optional()
    })
    .strict();

export interface RepoFile {
    readonly build: NonNullable<z.infer<typeof fileSchema>["build"]>;
    readonly before?: string;
    readonly health?: string;
    /** Null when the file says nothing about jobs, which leaves the service's own alone. */
    readonly jobs: readonly ServiceCronInput[] | null;
}

/** What is wrong with the file, in words for whoever wrote it. */
export class RepoFileError extends Error {
    constructor(where: string, what: string) {
        super(`${REPO_FILE}${where ? `, ${where}` : ""}: ${what}`);
        this.name = "RepoFileError";
    }
}

function refuse(error: z.ZodError, under: readonly (string | number)[] = []): never {
    const issue = error.issues[0]!;
    const at = [...under, ...issue.path].join(".");
    throw new RepoFileError(
        at,
        issue.code === "unrecognized_keys"
            ? `there is no setting called ${issue.keys.join(", ")}`
            : issue.message
    );
}

/** Ask the service itself for a page, with whichever client its image has. Sends
 *  CRON_SECRET when the service has one, so the page can tell who is asking. */
export function requestCommand(target: string, port: number, seconds: number): string {
    const url = `http://127.0.0.1:${port}${target}`;
    return [
        `u='${url}'; a="Authorization: Bearer $CRON_SECRET"`,
        `if command -v curl >/dev/null 2>&1; then curl -fsS -m ${seconds} -H "$a" "$u"`,
        `elif command -v wget >/dev/null 2>&1; then wget -q -T ${seconds} -O - --header "$a" "$u"`,
        `else U="$u" node -e 'fetch(process.env.U,{headers:{authorization:"Bearer "+(process.env.CRON_SECRET||"")}}).then(async r=>{console.log(await r.text());process.exit(r.ok?0:1)},e=>{console.error(String(e));process.exit(1)})'`,
        "fi"
    ].join("\n");
}

/** A job's command as the file says it: the page again, when it is one of ours. */
function askedPath(command: string): { path: string } | { run: string } {
    const page = /^u='http:\/\/127\.0\.0\.1:\d+(\/[^']*)'; a="Authorization: /.exec(command)?.[1];
    return page ? { path: page } : { run: command };
}

/** The file as settings. Throws `RepoFileError` naming the first thing wrong. */
export function parseRepoFile(text: string, port: number): RepoFile {
    if (Buffer.byteLength(text) > MAX_BYTES) throw new RepoFileError("", "it is too long");
    let raw: unknown;
    try {
        // No aliases: a few lines of them unfold into more than fits in memory.
        raw = parse(text, { maxAliasCount: 0 }) ?? {};
    } catch (error) {
        const line = (error as { linePos?: { line: number }[] }).linePos?.[0]?.line;
        throw new RepoFileError(line ? `line ${line}` : "", "it is not valid YAML");
    }
    const read = fileSchema.safeParse(raw);
    if (!read.success) refuse(read.error);
    const names = new Set<string>();
    const jobs = read.data.jobs?.map((job, index) => {
        const timeout = job.timeout ?? 900;
        const made = serviceCronInputSchema.safeParse({
            name: job.name,
            schedule: job.schedule,
            timezone: job.timezone,
            command: job.path ? requestCommand(job.path, port, timeout) : job.run,
            timeoutSeconds: timeout,
            maxAttempts: job.attempts
        });
        if (!made.success) return refuse(made.error, ["jobs", index]);
        if (names.has(made.data.name))
            throw new RepoFileError(`jobs.${index}`, `${made.data.name} is there twice`);
        names.add(made.data.name);
        return made.data;
    });
    return {
        build: read.data.build ?? {},
        ...(read.data.deploy?.before ? { before: read.data.deploy.before } : {}),
        ...(read.data.deploy?.health ? { health: read.data.deploy.health } : {}),
        jobs: jobs ?? null
    };
}

/** Which settings the file decides, as the keys they are written under. */
export function settingsIn(file: RepoFile): string[] {
    return [
        ...Object.keys(file.build).map((key) => `build.${key}`),
        ...(file.before ? ["deploy.before"] : []),
        ...(file.health ? ["deploy.health"] : []),
        ...(file.jobs ? ["jobs"] : [])
    ];
}

/** A file that says what a service is set to now, for somebody to add to the repository. */
export function writeRepoFile(now: {
    readonly build: Readonly<Record<string, string | undefined>>;
    readonly before: string | null;
    readonly health: string | undefined;
    readonly jobs: readonly Pick<
        ServiceCronInput,
        "name" | "schedule" | "timezone" | "command" | "timeoutSeconds" | "maxAttempts"
    >[];
}): string {
    const build = Object.fromEntries(Object.entries(now.build).filter(([, value]) => value));
    const deploy = {
        ...(now.before ? { before: now.before } : {}),
        ...(now.health ? { health: now.health } : {})
    };
    const file = {
        ...(Object.keys(build).length > 0 ? { build } : {}),
        ...(Object.keys(deploy).length > 0 ? { deploy } : {}),
        ...(now.jobs.length > 0
            ? {
                  jobs: now.jobs.map((job) => ({
                      name: job.name,
                      schedule: job.schedule,
                      ...(job.timezone === "UTC" ? {} : { timezone: job.timezone }),
                      ...askedPath(job.command),
                      ...(job.timeoutSeconds === 900 ? {} : { timeout: job.timeoutSeconds }),
                      ...(job.maxAttempts === 1 ? {} : { attempts: job.maxAttempts })
                  }))
              }
            : {})
    };
    return Object.keys(file).length > 0
        ? stringify(file, { lineWidth: 0, aliasDuplicateObjects: false })
        : stringify({
              build: { command: "npm run build", start: "npm start" },
              jobs: [{ name: "Clean up", schedule: "0 3 * * *", run: "npm run clean" }]
          });
}
