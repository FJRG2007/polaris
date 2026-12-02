/**
 * Network secrets, around the proxy that adds them
 * (`network-secrets-proxy.test.ts` runs that one):
 *
 * - The schema: an exact host the environment reaches, a header that is an
 *   HTTP token and not one of the connection's, a one-word prefix or none, a
 *   value with no control character; a change keeps a stored value it does
 *   not send; Basic encodes `user:password`.
 * - The boot: the values go to the proxy's container and nowhere in the
 *   session's environment; the session is told only where the proxy and its
 *   authority are; a full-access environment with secrets still gets a proxy,
 *   on its own networks, open; and nothing about the proxy changes for an
 *   environment without them.
 * - The trust step of the session's boot, run in a real shell against the
 *   real proxy: the authority fetched and put where each toolchain reads it,
 *   and a proxy that does not answer stopping the agent with the reason
 *   reported.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import * as schema from "@/lib/agents/environments/schema";
import { egressSessionEnv, environmentBoot, environmentEnv, injectionOf, needsEgressProxy } from "@/lib/agents/environments/apply";
import { EGRESS_CA_PATH, EGRESS_PROXY_SCRIPT, egressProxyEnv } from "@/lib/agents/environments/egress-proxy";
import type { BootEnvironment } from "@/lib/agents/environments/store";
import * as commands from "@/lib/agents/session-commands";
import { guardEnv } from "@/lib/agents/session-runtime";
import { containerNetworks, egressService } from "@/lib/agents/session-container";
import { sessionNetwork } from "@/lib/agents/session-network";
import enPolar from "../../../messages/en-US/polar.json";
import esPolar from "../../../messages/es-ES/polar.json";

const SESSION = "00000000-0000-4000-8000-0000000e1001";
const VALUE = "sk_live_should_never_be_in_the_session";

const network = { networkAccess: "limited" as const, allowedHosts: ["api.stripe.com"], allowPackageManagers: false };

describe("a network secret as it is typed", () => {
    const good = { name: "Stripe", host: "API.Stripe.com.", header: "Authorization", prefix: "Bearer", value: ` ${VALUE} ` };

    it("is normalized: the host lowercased, the value trimmed", () => {
        expect(schema.checkNetworkSecret(good)).toEqual({
            value: { name: "Stripe", host: "api.stripe.com", header: "Authorization", prefix: "Bearer", value: VALUE }
        });
        // The header and prefix have their defaults.
        expect(schema.checkNetworkSecret({ name: "x", host: "api.stripe.com", value: "v" })).toEqual({
            value: { name: "x", host: "api.stripe.com", header: "Authorization", prefix: "Bearer", value: "v" }
        });
    });

    it("refuses a host that is not one exact public name", () => {
        for (const [host, problem] of [
            ["*.stripe.com", "hostWildcard"],
            ["10.0.0.1", "hostAddress"],
            ["https://api.stripe.com", "hostShape"],
            ["metadata.internal", "hostInternal"],
            ["", "required"]
        ] as const) {
            const checked = schema.checkNetworkSecret({ ...good, host });
            expect("issues" in checked && checked.issues.map((issue) => issue.problem)).toContain(problem);
        }
    });

    it("refuses a header that is not a token, or belongs to the connection", () => {
        expect(schema.headerProblem("X Api Key")).toBe("headerShape");
        expect(schema.headerProblem("X-Api-Key\r\nEvil: 1")).toBe("headerShape");
        for (const header of ["Host", "content-length", "Transfer-Encoding", "Proxy-Authorization", "Connection", "Upgrade"])
            expect(schema.headerProblem(header)).toBe("headerReserved");
        expect(schema.headerProblem("X-Api-Key")).toBeNull();
        expect(schema.headerProblem("authorization")).toBeNull();
    });

    it("takes one word for a prefix, or none", () => {
        expect(schema.prefixProblem("")).toBeNull();
        expect(schema.prefixProblem("Bearer")).toBeNull();
        expect(schema.prefixProblem("Bot")).toBeNull();
        expect(schema.prefixProblem("Bearer token")).toBe("prefixShape");
        expect(schema.prefixProblem("x".repeat(40))).toBe("tooLong");
    });

    it("refuses a value that would end the header and start another", () => {
        expect(schema.networkValueProblem("abc\r\nX-Evil: 1")).toBe("control");
        expect(schema.networkValueProblem("a\tb")).toBe("control");
        expect(schema.networkValueProblem("   ")).toBe("required");
        expect(schema.networkValueProblem("x".repeat(schema.NETWORK_SECRET_VALUE_MAX + 1))).toBe("tooLong");
    });

    it("is part of the environment's own check, by name, once", () => {
        const twice = schema.validateEnvironment({ name: "Web", networkSecrets: { set: [good, { ...good, name: "stripe" }] } });
        expect(!twice.ok && twice.issues).toEqual([{ field: "networkSecrets", at: "stripe", problem: "duplicate" }]);
        const fine = schema.validateEnvironment({ name: "Web", networkSecrets: { set: [good], remove: [" Old "] } });
        expect(fine.ok && fine.value.networkSecretChanges).toEqual({
            set: [{ name: "Stripe", host: "api.stripe.com", header: "Authorization", prefix: "Bearer", value: VALUE }],
            remove: ["Old"]
        });
        // A field nobody knows is refused, as before.
        expect(schema.validateEnvironment({ name: "Web", networkSecrets: { set: [{ ...good, extra: 1 }] } }).ok).toBe(false);
    });
});

describe("where a network secret's host must be", () => {
    it("is reachable by the environment's own network", () => {
        expect(schema.networkSecretHostReachable("api.stripe.com", network)).toBe(true);
        expect(schema.networkSecretHostReachable("api.other.com", network)).toBe(false);
        // Always reachable: GitHub and the agents' providers.
        expect(schema.networkSecretHostReachable("api.github.com", { ...network, networkAccess: "none" })).toBe(true);
        expect(schema.networkSecretHostReachable("api.openai.com", { ...network, networkAccess: "none" })).toBe(true);
        expect(schema.networkSecretHostReachable("api.stripe.com", { ...network, networkAccess: "none" })).toBe(false);
        // The registries while those are allowed, suffixes included.
        expect(schema.networkSecretHostReachable("registry.npmjs.org", network)).toBe(false);
        expect(schema.networkSecretHostReachable("registry.npmjs.org", { ...network, allowPackageManagers: true })).toBe(true);
        expect(schema.networkSecretHostReachable("foo.r2.cloudflarestorage.com", { ...network, allowPackageManagers: true })).toBe(true);
        expect(schema.networkSecretHostReachable("anything.example", { ...network, networkAccess: "unrestricted" })).toBe(true);
    });

    it("is checked on the whole set once merged", () => {
        const meta = [
            { name: "A", host: "api.stripe.com", header: "Authorization", prefix: "Bearer" },
            { name: "B", host: "api.stripe.com", header: "authorization", prefix: "" },
            { name: "C", host: "api.other.com", header: "X-Key", prefix: "" }
        ];
        expect(schema.networkSecretsIssues(meta, network)).toEqual([
            { field: "networkSecrets", at: "B", problem: "duplicate" },
            { field: "networkSecrets", at: "C", problem: "hostNotAllowed" }
        ]);
    });
});

describe("merging a change into the stored network secrets", () => {
    const stored = {
        meta: [{ name: "Stripe", host: "api.stripe.com", header: "Authorization", prefix: "Bearer" }],
        values: { Stripe: "old-value" }
    };

    it("keeps a value not sent, replaces one sent, and removes by name", () => {
        expect(
            schema.mergeNetworkSecrets(stored, { set: [{ name: "stripe", host: "api.stripe.com", header: "X-Key", prefix: "" }], remove: [] })
        ).toEqual({ meta: [{ name: "stripe", host: "api.stripe.com", header: "X-Key", prefix: "" }], values: { stripe: "old-value" } });
        expect(
            schema.mergeNetworkSecrets(stored, {
                set: [{ name: "Stripe", host: "api.stripe.com", header: "Authorization", prefix: "Bearer", value: "new" }],
                remove: []
            })
        ).toEqual({ meta: stored.meta, values: { Stripe: "new" } });
        expect(schema.mergeNetworkSecrets(stored, { set: [], remove: ["STRIPE"] })).toEqual({ meta: [], values: {} });
    });

    it("needs a value for a new one", () => {
        expect(schema.mergeNetworkSecrets(stored, { set: [{ name: "New", host: "a.com", header: "X", prefix: "" }], remove: [] })).toEqual({
            issues: [{ field: "networkSecrets", at: "New", problem: "required" }]
        });
    });
});

describe("the header value the proxy sends", () => {
    it("is the prefix and the value, Basic's user:password encoded", () => {
        expect(schema.networkHeaderValue("Bearer", "abc")).toBe("Bearer abc");
        expect(schema.networkHeaderValue("", "abc")).toBe("abc");
        expect(schema.networkHeaderValue("Basic", "me:pässword")).toBe(`Basic ${Buffer.from("me:pässword").toString("base64")}`);
        expect(schema.networkHeaderValue("Basic", "bWU6cHc=")).toBe("Basic bWU6cHc=");
    });
});

const environment = (over: Partial<BootEnvironment> = {}): BootEnvironment => ({
    id: "00000000-0000-4000-8000-0000000e1002",
    name: "Payments",
    networkAccess: "limited",
    allowedHosts: ["api.stripe.com"],
    allowPackageManagers: false,
    allowMcpServers: false,
    variables: { NODE_ENV: "development" },
    secrets: { VISIBLE_TOKEN: "visible-to-the-agent" },
    networkSecrets: [
        { name: "Stripe", host: "api.stripe.com", header: "Authorization", prefix: "Bearer", value: VALUE },
        // Bound to a host this policy does not reach: the proxy is not asked to read it.
        { name: "Elsewhere", host: "api.elsewhere.com", header: "X-Key", prefix: "", value: "unused" }
    ],
    setupScript: "",
    mcpUrls: [],
    ...over
});

const context = { baseUrl: "https://polaris.example.org", cli: "claude", install: null, agentEnv: {} };

describe("a session's boot with network secrets", () => {
    it("hands the proxy the headers for the hosts it reaches, and the session none of them", () => {
        const boot = environmentBoot(environment(), context)!;
        expect(boot.injection).toEqual([{ host: "api.stripe.com", header: "Authorization", value: `Bearer ${VALUE}` }]);
        const sessionEnv = guardEnv({
            ...environmentEnv(boot),
            ...egressSessionEnv(boot, commands.egressServiceName(SESSION))
        });
        const all = JSON.stringify(sessionEnv);
        expect(all).not.toContain(VALUE);
        expect(all).not.toContain(Buffer.from(VALUE).toString("base64"));
        expect(all).not.toContain("unused");
        // The ordinary secrets stay variables, as they were.
        expect(sessionEnv.VISIBLE_TOKEN).toBe("visible-to-the-agent");
        expect(sessionEnv.POLARIS_EGRESS_CA_URL).toBe(`http://${commands.egressServiceName(SESSION)}:3128${EGRESS_CA_PATH}`);
        expect(sessionEnv.HTTPS_PROXY).toBe(`http://${commands.egressServiceName(SESSION)}:3128`);
        // The proxy itself is never proxied, so the boot reaches it.
        expect(sessionEnv.NO_PROXY).toContain(commands.egressServiceName(SESSION));
    });

    it("puts the secrets in the proxy's container, and only there", () => {
        const boot = environmentBoot(environment(), context)!;
        const proxy = egressService({ id: SESSION }, "node:24", "missing", boot.policy, ["a"], boot.injection);
        const secrets = JSON.parse(Buffer.from(proxy.env.POLARIS_EGRESS_SECRETS!, "base64").toString("utf8"));
        expect(secrets).toEqual(boot.injection);
        expect(() => guardEnv(proxy.env)).not.toThrow();
    });

    it("gives a full-access environment a proxy too, open, on the session's own networks", () => {
        const boot = environmentBoot(environment({ networkAccess: "unrestricted" }), context)!;
        expect(boot.policy).toBeNull();
        expect(needsEgressProxy(boot)).toBe(true);
        expect(injectionOf(environment().networkSecrets, null)).toHaveLength(2);
        const layout = containerNetworks({ id: SESSION }, boot.policy, [sessionNetwork(SESSION)]);
        // Not sealed: the session keeps its own network, and the proxy joins it.
        expect(layout.session).toEqual([sessionNetwork(SESSION)]);
        const proxy = egressService({ id: SESSION }, "node:24", "missing", boot.policy, layout.session, boot.injection);
        expect(JSON.parse(Buffer.from(proxy.env.POLARIS_EGRESS_POLICY!, "base64").toString())).toEqual({ open: true });
        expect(proxy.networks).toEqual([sessionNetwork(SESSION)]);
    });

    it("changes nothing for an environment without them", () => {
        const boot = environmentBoot(environment({ networkAccess: "unrestricted", networkSecrets: [] }), context)!;
        expect(needsEgressProxy(boot)).toBe(false);
        expect(egressSessionEnv(boot, "x")).toEqual({});
        expect(egressSessionEnv(null, "x")).toEqual({});
        const limited = environmentBoot(environment({ networkSecrets: [] }), context)!;
        expect(egressSessionEnv(limited, "x").POLARIS_EGRESS_CA_URL).toBeUndefined();
        expect(egressProxyEnv(limited.policy, limited.injection).POLARIS_EGRESS_SECRETS).toBeUndefined();
    });

    it("trusts the proxy before the checkout, and in every window opened later", () => {
        const setup = commands.SESSION_SETUP;
        const trust = setup.indexOf(commands.EGRESS_TRUST.join("\n"));
        expect(trust).toBeGreaterThan(setup.indexOf(commands.ENVIRONMENT_EXPORT.join("\n")));
        expect(trust).toBeLessThan(setup.indexOf("git clone"));
        expect(commands.AGENT_ENV_SCRUB.join("\n")).toContain(commands.EGRESS_TRUST_EXPORT.join("\n"));
    });
});

describe("the boot's trust step, in a real shell against the real proxy", () => {
    const dir = mkdtempSync(join(tmpdir(), "polaris-egress-trust-"));
    let proxy: ChildProcess;
    let port = 0;
    let output = "";

    beforeAll(async () => {
        const file = join(dir, "proxy.js");
        writeFileSync(file, EGRESS_PROXY_SCRIPT);
        port = await new Promise<number>((resolve) => {
            const server = net.createServer();
            server.listen(0, "127.0.0.1", () => {
                const found = (server.address() as net.AddressInfo).port;
                server.close(() => resolve(found));
            });
        });
        proxy = spawn(process.execPath, [file], {
            env: {
                ...egressProxyEnv(null, [{ host: "api.stripe.com", header: "Authorization", value: `Bearer ${VALUE}` }]),
                POLARIS_EGRESS_PORT: String(port),
                POLARIS_EGRESS_BIND: "127.0.0.1",
                POLARIS_EGRESS_STATE: join(dir, "proxy-state"),
                PATH: process.env.PATH ?? ""
            },
            stdio: ["ignore", "pipe", "pipe"]
        });
        proxy.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`the proxy did not start: ${output}`)), 10_000);
            proxy.stdout?.on("data", (chunk: Buffer) => {
                output += chunk.toString();
                if (output.includes("listening")) {
                    clearTimeout(timer);
                    resolve();
                }
            });
        });
    }, 20_000);

    afterAll(() => proxy?.kill());

    const run = (url: string, state: string, extra: Record<string, string> = {}) => {
        return spawnSync(
            "sh",
            [
                "-c",
                [
                    "set -e",
                    ...commands.EGRESS_TRUST,
                    'printf "%s|%s|%s|%s|%s" "${NODE_EXTRA_CA_CERTS:-}" "${SSL_CERT_FILE:-}" "${REQUESTS_CA_BUNDLE:-}" "${CURL_CA_BUNDLE:-}" "${GIT_SSL_CAINFO:-}"',
                    "echo",
                    "echo agent-would-start"
                ].join("\n")
            ],
            {
                env: {
                    PATH: process.env.PATH ?? "",
                    HOME: state,
                    POLARIS_STATE_DIR: state,
                    POLARIS_EGRESS_CA_URL: url,
                    POLARIS_EGRESS_CA_DIR: join(state, "ca"),
                    POLARIS_EGRESS_SYSTEM_TRUST: "no",
                    POLARIS_HOOK_SCRIPT: Buffer.from(`cat > "${join(state, "reported.json")}"\n`).toString("base64"),
                    ...extra
                },
                encoding: "utf8",
                input: "",
                timeout: 30_000,
                cwd: state
            }
        ).stdout;
    };

    it("fetches the proxy's authority and names it for every toolchain", () => {
        const state = mkdtempSync(join(dir, "ok-"));
        const said = run(`http://127.0.0.1:${port}${EGRESS_CA_PATH}`, state);
        expect(said).toContain("agent-would-start");
        const ca = readFileSync(join(state, "ca", "ca.pem"), "utf8");
        expect(ca).toContain("BEGIN CERTIFICATE");
        const [node, ssl, requests, curl, git] = said.split("\n")[0]!.split("|");
        expect(node).toBe(join(state, "ca", "ca.pem"));
        // The bundle, where this machine has a system one to start from:
        // the system's authorities and the proxy's together.
        if (existsSync("/etc/ssl/certs/ca-certificates.crt") || existsSync("/etc/pki/tls/certs/ca-bundle.crt") || existsSync("/etc/ssl/cert.pem")) {
            expect(ssl).toBe(join(state, "ca", "bundle.pem"));
            expect([requests, curl, git]).toEqual([ssl, ssl, ssl]);
            const bundle = readFileSync(ssl!, "utf8");
            expect(bundle.endsWith(ca)).toBe(true);
            expect(bundle.split("BEGIN CERTIFICATE").length).toBeGreaterThan(2);
        }
        // The key never left the proxy.
        expect(ca).not.toContain("PRIVATE KEY");
    }, 40_000);

    it("stops the agent, and reports why, when the proxy does not answer", () => {
        const state = mkdtempSync(join(dir, "down-"));
        const said = run("http://127.0.0.1:1/polaris-egress/ca.pem", state, { POLARIS_EGRESS_CA_TRIES: "1" });
        expect(said).toContain("did not answer");
        expect(said).not.toContain("agent-would-start");
        expect(JSON.parse(readFileSync(join(state, "reported.json"), "utf8"))).toEqual({
            hook_event_name: "StopFailure",
            error: expect.stringContaining("network secrets cannot be used")
        });
    }, 40_000);

    it("does nothing for a session whose proxy adds no secrets", () => {
        const state = mkdtempSync(join(dir, "none-"));
        const said = run("", state);
        expect(said).toContain("agent-would-start");
        expect(said.split("\n")[0]).toBe("||||");
    });

    it("is read back by a window opened later", () => {
        const state = mkdtempSync(join(dir, "later-"));
        run(`http://127.0.0.1:${port}${EGRESS_CA_PATH}`, state);
        const later = spawnSync("sh", ["-c", [...commands.EGRESS_TRUST_EXPORT, 'printf %s "${NODE_EXTRA_CA_CERTS:-}"'].join("\n")], {
            env: {
                PATH: process.env.PATH ?? "",
                HOME: state,
                POLARIS_EGRESS_CA_URL: "http://x",
                POLARIS_EGRESS_CA_DIR: join(state, "ca")
            },
            encoding: "utf8"
        });
        expect(later.stdout).toBe(join(state, "ca", "ca.pem"));
    }, 40_000);
});

describe("the words", () => {
    const keys = [
        "fields.networkSecrets",
        "fields.networkSecretsHint",
        "fields.networkName",
        "fields.networkHost",
        "fields.networkHeader",
        "fields.networkPrefix",
        "fields.networkValue",
        "fields.networkValueKeep",
        "issue.headerShape",
        "issue.headerReserved",
        "issue.prefixShape",
        "issue.hostNotAllowed",
        "summary.networkSecrets",
        "addNetworkSecret",
        "refusal.proxyFailed",
        "refusal.secretsOnlyHere"
    ];
    const at = (catalog: unknown, key: string) =>
        key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], (catalog as { environments: unknown }).environments);

    it("are in both catalogs", () => {
        for (const key of keys) {
            expect(typeof at(enPolar, key), key).toBe("string");
            expect(typeof at(esPolar, key), key).toBe("string");
        }
    });
});
