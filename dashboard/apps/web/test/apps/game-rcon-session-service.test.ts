/**
 * Every way a Java server is spoken to goes over its one kept console session.
 *
 * The machine here offers an exec that can run on pipes, as the local daemon
 * does, and the console tool behind it answers each line with an echo. What is
 * counted is how many tools were started (each one RCON connection) and how
 * many one-shot `rcon-cli` runs still happened (each one connection too).
 */

import { Duplex, PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
    desiredState: "running",
    execs: [] as { cmd: readonly string[]; tty: boolean | undefined }[],
    runs: [] as string[][]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        installedApp: {
            findFirst: async ({ where }: { where: { id: string } }) => ({
                id: where.id,
                name: "Survival",
                applicationId: `app-${where.id}`,
                catalogId: "minecraft",
                config: "{}"
            })
        },
        application: {
            findFirst: async ({ where }: { where: { id: string } }) => ({
                id: where.id,
                desiredState: fake.desiredState,
                sourceConfig: "{}",
                target: { id: "local", kind: "local", hostId: null }
            })
        }
    }
}));

/** The console tool on pipes: `> `, then each line's answer and the next prompt. */
function tool() {
    const input = new PassThrough();
    const output = new PassThrough();
    output.write("> ");
    let pending = "";
    input.on("data", (chunk: Buffer) => {
        pending += chunk.toString("utf8");
        let at: number;
        while ((at = pending.indexOf("\n")) !== -1) {
            const line = pending.slice(0, at);
            pending = pending.slice(at + 1);
            const answer = line.startsWith("gamerule ")
                ? `Gamerule ${line.split(" ")[1]} is currently set to: true`
                : `echo:${line}`;
            setTimeout(() => output.write(`${answer}\n> `), 1);
        }
    });
    return {
        stream: Duplex.from({ readable: output, writable: input }),
        resize: async () => undefined,
        close: async () => {
            output.end();
        }
    };
}

vi.mock("@polaris/app-host", () => {
    const ports = {
        execPipes: true,
        exec: async (spec: { cmd: readonly string[]; tty?: boolean }) => {
            fake.execs.push({ cmd: spec.cmd, tty: spec.tty });
            return tool();
        },
        runIn: (_container: string, argv: string[]) => {
            fake.runs.push(argv);
            return Promise.resolve({ code: 0, output: "" });
        },
        dispose: async () => undefined,
        readFile: async () => new ReadableStream(),
        trimWorld: null
    };
    const known: Record<string, Record<string, unknown>> = {
        deployRuntime: { getPorts: async () => ports },
        deployReleases: {
            currentReleaseRef: async () => ({ name: "polaris-mc", portSubject: "mc" })
        }
    };
    const stub = (name: string) =>
        new Proxy(known[name] ?? {}, {
            get: (target, key: string) => target[key] ?? (async () => undefined)
        });
    return { host: new Proxy({}, { get: (_target, name: string) => stub(name) }) };
});

const service = await import("@polaris-app/game-servers/src/lib/minecraft/service");
const rules = await import("@polaris-app/game-servers/src/lib/minecraft/rules-service");

let server = 0;
/** A fresh server per test, so each starts without a session. */
const next = (): string => `mc-${(server += 1)}`;

beforeEach(() => {
    fake.desiredState = "running";
    fake.execs = [];
    fake.runs = [];
});

describe("a Java server's commands", () => {
    it("share one console session however many there are and whoever sends them", async () => {
        const id = next();
        const answers = await Promise.all(
            Array.from({ length: 20 }, (_, index) =>
                service.runServerCommand("owner", id, ["say", `hello ${index}`])
            )
        );
        expect(answers).toEqual(Array.from({ length: 20 }, (_, index) => `echo:say hello ${index}\n`));
        const { server: held, close } = await service.openServerContainer("owner", id);
        expect(await held.say(["list"])).toBe("echo:list\n");
        expect(await held.sayEach!([["list"], ["seed"]])).toEqual(["echo:list", "echo:seed"]);
        await held.sayAll(["time set day", "weather clear"]);
        await close();

        expect(fake.execs).toEqual([{ cmd: ["sh", "-c", "exec rcon-cli 2>&1"], tty: false }]);
        expect(fake.runs).toEqual([]);
    });

    it("reads every world rule over that session rather than one connection per rule", async () => {
        const id = next();
        const read = await service.withServerContainer("owner", id, (held) =>
            rules.readWorldRules(held)
        );
        expect(read.answering).toBe(true);
        expect(Object.keys(read.values).length).toBeGreaterThan(5);
        expect(fake.execs).toHaveLength(1);
        expect(fake.runs).toEqual([]);
    });

    it("opens nothing for a server Polaris means to be stopped", async () => {
        fake.desiredState = "stopped";
        await service.runServerCommand("owner", next(), ["list"]);
        expect(fake.execs).toEqual([]);
        expect(fake.runs).toEqual([["rcon-cli", "list"]]);
    });
});
