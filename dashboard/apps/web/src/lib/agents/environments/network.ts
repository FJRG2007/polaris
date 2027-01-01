/**
 * Which hosts a session's container may reach, as the list its egress proxy
 * enforces (`egress-proxy.ts`). Pure, so the decision is asserted on its own.
 *
 * At every level but unrestricted the container is on a network with no route
 * out (`sealedNetwork`), and the proxy beside it is the only way anywhere. Some
 * hosts are always on the list, because without them there is no session at
 * all - the same exceptions Claude Code on the web makes even at None:
 *
 * - this Polaris itself, which the agent reports to, takes its tools from and
 *   asks for its git credential;
 * - GitHub, which the checkout is cloned from and pushed to;
 * - the agent's own provider and the registry it installs from, and any
 *   endpoint its sign-in names (a gateway, a custom base URL).
 *
 * Limited adds the hosts the environment lists, the package registries while
 * "allow package managers" is on (Claude Code on the web's default allowlist),
 * and the person's MCP servers while that is on.
 */

import type { NetworkAccess } from "./schema";

/** Public hosts and `*.suffix` entries, plus hosts trusted on one port even at
 *  a private address (only this Polaris). */
export interface EgressPolicy {
    readonly exact: readonly string[];
    readonly suffixes: readonly string[];
    readonly trusted: readonly string[];
}

/** GitHub, for the clone, the push, `gh` and the releases it installs from. */
export const GITHUB_HOSTS = [
    "github.com",
    "www.github.com",
    "api.github.com",
    "codeload.github.com",
    "objects.githubusercontent.com",
    "raw.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "uploads.github.com"
] as const;

/** Where each agent's own requests go, from its documentation. A tool missing
 *  here still gets the hosts its install command and its sign-in name. */
export const AGENT_HOSTS: Readonly<Record<string, readonly string[]>> = {
    claude: [
        "api.anthropic.com",
        "statsig.anthropic.com",
        "console.anthropic.com",
        "claude.ai",
        "platform.claude.com",
        "downloads.claude.ai"
    ],
    codex: ["api.openai.com", "chatgpt.com", "auth.openai.com"],
    gemini: [
        "generativelanguage.googleapis.com",
        "cloudcode-pa.googleapis.com",
        "oauth2.googleapis.com",
        "accounts.google.com",
        "play.googleapis.com"
    ],
    copilot: ["api.githubcopilot.com", "api.individual.githubcopilot.com", "copilot-proxy.githubusercontent.com"],
    opencode: ["opencode.ai", "models.dev"],
    qwen: ["dashscope.aliyuncs.com", "chat.qwen.ai"],
    amp: ["ampcode.com"],
    cursor: ["api2.cursor.sh", "cursor.com"],
    grok: ["api.x.ai"],
    kimi: ["api.moonshot.ai", "code.kimi.com"],
    "deepseek-harness": ["api.deepseek.com"],
    "minimax-code": ["api.minimax.io"],
    vibe: ["api.mistral.ai"],
    auggie: ["api.augmentcode.com"],
    droid: ["api.factory.ai", "app.factory.ai"]
};

/** The registry every Node tool and Polaris's own installs (Enigma, the agent) use. */
const NPM_HOSTS = ["registry.npmjs.org"] as const;
const PYTHON_HOSTS = ["pypi.org", "files.pythonhosted.org"] as const;
const UV_HOSTS = [
    "astral.sh",
    "releases.astral.sh",
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com"
] as const;

/**
 * The package registries, toolchains and cloud SDK hosts "allow package
 * managers" opens: Claude Code on the web's default allowlist
 * (https://code.claude.com/docs/en/cloud-environments#default-allowed-domains),
 * plus Debian's archive, which the session image is built on. `*.` matches
 * every subdomain and never the bare name.
 */
export const PACKAGE_HOSTS: readonly string[] = [
    "api.anthropic.com", "docs.claude.com", "platform.claude.com", "code.claude.com", "claude.ai", "claude.com",
    "github.com", "www.github.com", "api.github.com", "npm.pkg.github.com", "raw.githubusercontent.com",
    "pkg-npm.githubusercontent.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com",
    "codeload.github.com", "avatars.githubusercontent.com", "camo.githubusercontent.com", "gist.github.com",
    "gitlab.com", "www.gitlab.com", "registry.gitlab.com", "bitbucket.org", "www.bitbucket.org", "api.bitbucket.org",
    "registry-1.docker.io", "auth.docker.io", "index.docker.io", "hub.docker.com", "www.docker.com",
    "production.cloudflare.docker.com", "production.cloudfront.docker.com", "download.docker.com",
    "gcr.io", "*.gcr.io", "ghcr.io", "mcr.microsoft.com", "*.data.mcr.microsoft.com", "public.ecr.aws",
    "cloud.google.com", "accounts.google.com", "gcloud.google.com", "*.googleapis.com",
    "azure.com", "portal.azure.com", "microsoft.com", "www.microsoft.com", "*.microsoftonline.com",
    "packages.microsoft.com", "dotnet.microsoft.com", "dot.net", "visualstudio.com", "dev.azure.com",
    "*.amazonaws.com", "*.api.aws", "oracle.com", "www.oracle.com", "java.com", "www.java.com", "java.net",
    "www.java.net", "download.oracle.com", "yum.oracle.com", "*.r2.cloudflarestorage.com",
    "registry.npmjs.org", "www.npmjs.com", "www.npmjs.org", "npmjs.com", "npmjs.org", "yarnpkg.com",
    "registry.yarnpkg.com", "jsr.io", "npm.jsr.io",
    "pypi.org", "www.pypi.org", "files.pythonhosted.org", "pythonhosted.org", "test.pypi.org", "pypi.python.org",
    "pypa.io", "www.pypa.io",
    "rubygems.org", "www.rubygems.org", "api.rubygems.org", "index.rubygems.org", "ruby-lang.org",
    "www.ruby-lang.org", "rubyforge.org", "www.rubyforge.org", "rubyonrails.org", "www.rubyonrails.org",
    "rvm.io", "get.rvm.io",
    "crates.io", "www.crates.io", "index.crates.io", "static.crates.io", "rustup.rs", "static.rust-lang.org",
    "www.rust-lang.org",
    "proxy.golang.org", "sum.golang.org", "index.golang.org", "golang.org", "www.golang.org", "goproxy.io",
    "pkg.go.dev",
    "maven.org", "repo.maven.org", "central.maven.org", "repo1.maven.org", "repo.maven.apache.org",
    "maven.google.com", "jcenter.bintray.com", "gradle.org", "www.gradle.org", "services.gradle.org",
    "plugins.gradle.org", "plugins-artifacts.gradle.org", "kotlinlang.org", "www.kotlinlang.org", "spring.io",
    "repo.spring.io",
    "packagist.org", "www.packagist.org", "repo.packagist.org", "nuget.org", "www.nuget.org", "api.nuget.org",
    "pub.dev", "api.pub.dev", "hex.pm", "www.hex.pm", "cpan.org", "www.cpan.org", "metacpan.org",
    "www.metacpan.org", "api.metacpan.org", "cocoapods.org", "www.cocoapods.org", "cdn.cocoapods.org",
    "haskell.org", "www.haskell.org", "hackage.haskell.org", "swift.org", "www.swift.org",
    "archive.ubuntu.com", "security.ubuntu.com", "ubuntu.com", "www.ubuntu.com", "*.ubuntu.com",
    "ppa.launchpad.net", "launchpad.net", "www.launchpad.net", "*.nixos.org",
    "deb.debian.org", "security.debian.org",
    "dl.k8s.io", "pkgs.k8s.io", "k8s.io", "www.k8s.io",
    "releases.hashicorp.com", "apt.releases.hashicorp.com", "rpm.releases.hashicorp.com",
    "archive.releases.hashicorp.com", "hashicorp.com", "www.hashicorp.com",
    "repo.anaconda.com", "conda.anaconda.org", "anaconda.org", "www.anaconda.com", "anaconda.com", "continuum.io",
    "apache.org", "www.apache.org", "archive.apache.org", "downloads.apache.org",
    "eclipse.org", "www.eclipse.org", "download.eclipse.org", "nodejs.org", "www.nodejs.org",
    "developer.apple.com", "developer.android.com", "pkg.stainless.com", "binaries.prisma.sh",
    "http-intake.logs.datadoghq.com", "*.datadoghq.com", "*.datadoghq.eu", "api.honeycomb.io",
    "sourceforge.net", "*.sourceforge.net", "packagecloud.io", "*.packagecloud.io",
    "fonts.googleapis.com", "fonts.gstatic.com", "json-schema.org", "www.json-schema.org", "json.schemastore.org",
    "www.schemastore.org", "*.modelcontextprotocol.io"
];

/** The host of an http(s) URL, lowercase, or null for anything else. */
export function urlHost(value: string): { host: string; port: number } | null {
    if (!/^https?:\/\//i.test(value.trim())) return null;
    try {
        const url = new URL(value.trim());
        const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
        return { host: url.hostname.toLowerCase().replace(/^\[|\]$/g, ""), port };
    } catch {
        return null;
    }
}

/** Every http(s) host an install command fetches from, and the registries it names. */
export function installHosts(install: string | null): string[] {
    if (!install) return [];
    const hosts = new Set<string>();
    for (const match of install.matchAll(/https?:\/\/[^\s'"|)]+/g)) {
        const found = urlHost(match[0]);
        if (found) hosts.add(found.host);
    }
    if (/\bnpm\b|\bnpx\b/.test(install)) NPM_HOSTS.forEach((host) => hosts.add(host));
    if (/\bpip\b|\buv\b|\bpipx\b/.test(install)) PYTHON_HOSTS.forEach((host) => hosts.add(host));
    // uv itself, and the Python it downloads for a tool.
    if (install.startsWith("uv tool install ")) UV_HOSTS.forEach((host) => hosts.add(host));
    return [...hosts];
}

export interface EgressInput {
    readonly access: NetworkAccess;
    readonly allowedHosts: readonly string[];
    readonly allowPackageManagers: boolean;
    readonly allowMcpServers: boolean;
    /** URLs of the person's MCP servers (their Polar connectors). */
    readonly mcpUrls: readonly string[];
    /** This Polaris's own address, as the session is told it. */
    readonly baseUrl: string;
    readonly cli: string;
    readonly install: string | null;
    /** The values the agent is handed (credentials, model settings): any URL in
     *  them is an endpoint the agent was told to use. */
    readonly agentEnv: Readonly<Record<string, string>>;
}

/** The list the proxy enforces, or null when the environment reaches anything. */
export function egressPolicy(input: EgressInput): EgressPolicy | null {
    if (input.access === "unrestricted") return null;
    const exact = new Set<string>([...GITHUB_HOSTS, ...NPM_HOSTS, ...(AGENT_HOSTS[input.cli] ?? [])]);
    for (const host of installHosts(input.install)) exact.add(host);
    // An endpoint the agent was told to use - a gateway, a model server on the
    // LAN - is Polaris's own configuration, so it is trusted on its port as
    // this Polaris is, private address and all.
    const trusted = new Set<string>();
    for (const value of Object.values(input.agentEnv)) {
        const found = urlHost(value);
        if (found) trusted.add(`${found.host}:${found.port}`);
    }
    const suffixes = new Set<string>();
    if (input.access === "limited") {
        for (const host of input.allowedHosts) exact.add(host);
        if (input.allowPackageManagers) {
            for (const entry of PACKAGE_HOSTS) {
                if (entry.startsWith("*.")) suffixes.add(entry.slice(2));
                else exact.add(entry);
            }
        }
        if (input.allowMcpServers) {
            for (const url of input.mcpUrls) {
                const found = urlHost(url);
                if (found && (found.port === 443 || found.port === 80)) exact.add(found.host);
            }
        }
    }
    const base = urlHost(input.baseUrl);
    if (base) trusted.add(`${base.host}:${base.port}`);
    return { exact: [...exact].sort(), suffixes: [...suffixes].sort(), trusted: [...trusted].sort() };
}

/**
 * Whether the policy lets a connection to `host`:`port` through, and how:
 * `trusted` may go to a private address, `public` only to a public one.
 * The same rule the proxy runs; kept here too so the settings screen and the
 * tests can ask it.
 */
export function egressAllows(policy: EgressPolicy, host: string, port: number): "trusted" | "public" | null {
    const name = host.toLowerCase().replace(/\.$/, "");
    if (policy.trusted.includes(`${name}:${port}`)) return "trusted";
    if (port !== 443 && port !== 80) return null;
    if (policy.exact.includes(name)) return "public";
    if (policy.suffixes.some((suffix) => name.endsWith(`.${suffix}`))) return "public";
    return null;
}
