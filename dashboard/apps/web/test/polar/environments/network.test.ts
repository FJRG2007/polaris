/**
 * The egress list a restricted session's proxy enforces: unrestricted is no
 * proxy at all; None is only what a session needs (this Polaris, GitHub, the
 * agent's provider, its installer and any endpoint its sign-in names);
 * Limited adds the listed hosts, the package registries while allowed, and the
 * person's MCP servers while allowed.
 */

import { describe, expect, it } from "vitest";
import { egressAllows, egressPolicy, installHosts, PACKAGE_HOSTS, type EgressInput } from "@/lib/agents/environments/network";

const input = (over: Partial<EgressInput> = {}): EgressInput => ({
    access: "limited",
    allowedHosts: [],
    allowPackageManagers: false,
    allowMcpServers: false,
    mcpUrls: [],
    baseUrl: "https://polaris.example.org",
    cli: "claude",
    install: "npm install -g @anthropic-ai/claude-code",
    agentEnv: {},
    ...over
});

describe("the egress policy", () => {
    it("is no policy at all for full access", () => {
        expect(egressPolicy(input({ access: "unrestricted" }))).toBeNull();
    });

    it("at None reaches only what the session needs", () => {
        const policy = egressPolicy(
            input({
                access: "none",
                allowedHosts: ["api.example.com"],
                allowPackageManagers: true,
                allowMcpServers: true,
                mcpUrls: ["https://mcp.example.com/sse"],
                agentEnv: { ANTHROPIC_BASE_URL: "http://gateway.lan:4000/v1", TOKEN: "not-a-url" }
            })
        )!;
        expect(egressAllows(policy, "api.anthropic.com", 443)).toBe("public");
        expect(egressAllows(policy, "github.com", 443)).toBe("public");
        expect(egressAllows(policy, "registry.npmjs.org", 443)).toBe("public");
        expect(egressAllows(policy, "polaris.example.org", 443)).toBe("trusted");
        expect(egressAllows(policy, "gateway.lan", 4000)).toBe("trusted");
        // What None leaves out, whatever else is set.
        expect(egressAllows(policy, "api.example.com", 443)).toBeNull();
        expect(egressAllows(policy, "pypi.org", 443)).toBeNull();
        expect(egressAllows(policy, "mcp.example.com", 443)).toBeNull();
        expect(policy.suffixes).toEqual([]);
    });

    it("at Limited adds the listed hosts, the registries and the MCP servers only when allowed", () => {
        const closed = egressPolicy(input({ allowedHosts: ["api.example.com"], mcpUrls: ["https://mcp.example.com"] }))!;
        expect(egressAllows(closed, "api.example.com", 443)).toBe("public");
        expect(egressAllows(closed, "sub.api.example.com", 443)).toBeNull();
        expect(egressAllows(closed, "pypi.org", 443)).toBeNull();
        expect(egressAllows(closed, "mcp.example.com", 443)).toBeNull();

        const open = egressPolicy(
            input({ allowPackageManagers: true, allowMcpServers: true, mcpUrls: ["https://mcp.example.com/mcp", "http://10.0.0.5:9000"] })
        )!;
        expect(egressAllows(open, "pypi.org", 443)).toBe("public");
        expect(egressAllows(open, "storage.googleapis.com", 443)).toBe("public");
        expect(egressAllows(open, "googleapis.com", 443)).toBeNull();
        expect(egressAllows(open, "mcp.example.com", 443)).toBe("public");
        // An MCP server on an odd port is not opened by the toggle.
        expect(egressAllows(open, "10.0.0.5", 9000)).toBeNull();
    });

    it("lets only 80 and 443 through, except a trusted host's own port", () => {
        const policy = egressPolicy(input({ baseUrl: "http://192.168.1.10:3000", allowedHosts: ["api.example.com"] }))!;
        expect(egressAllows(policy, "api.example.com", 22)).toBeNull();
        expect(egressAllows(policy, "api.example.com", 80)).toBe("public");
        expect(egressAllows(policy, "192.168.1.10", 3000)).toBe("trusted");
        expect(egressAllows(policy, "192.168.1.10", 22)).toBeNull();
        expect(egressAllows(policy, "API.EXAMPLE.COM.", 443)).toBe("public");
    });

    it("reaches the hosts an agent's install fetches from", () => {
        expect(installHosts("curl -fsSL https://cursor.com/install | bash")).toEqual(["cursor.com"]);
        expect(installHosts("python -m pip install aider-install")).toEqual(["pypi.org", "files.pythonhosted.org"]);
        expect(installHosts(null)).toEqual([]);
        const policy = egressPolicy(input({ access: "none", cli: "cursor", install: "curl -fsSL https://cursor.com/install | bash" }))!;
        expect(egressAllows(policy, "cursor.com", 443)).toBe("public");
        expect(egressAllows(policy, "api2.cursor.sh", 443)).toBe("public");
    });

    it("carries Claude Code on the web's package list, wildcards as suffixes", () => {
        expect(PACKAGE_HOSTS).toContain("registry.npmjs.org");
        expect(PACKAGE_HOSTS).toContain("*.amazonaws.com");
        expect(PACKAGE_HOSTS.every((entry) => entry === entry.toLowerCase() && !entry.includes(" "))).toBe(true);
    });
});
