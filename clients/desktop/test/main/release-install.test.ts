/**
 * The install itself: the file lands in Downloads under its own name only once
 * its size and SHA-256 match what GitHub lists, and only then is it started -
 * with an argument array, never a shell.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let downloads = "";
const spawned: { file: string; args: readonly string[]; options: Record<string, unknown>; }[] = [];
let exitCode = 0;

vi.mock("electron", () => ({
    app: { getPath: () => downloads },
    shell: { openPath: vi.fn(async () => "") }
}));
vi.mock("node:child_process", () => ({
    spawn: (file: string, args: readonly string[], options: Record<string, unknown>) => {
        spawned.push({ file, args, options });
        const child = Object.assign(new EventEmitter(), { unref: () => undefined });
        setTimeout(() => {
            child.emit("spawn");
            child.emit("exit", exitCode);
        }, 0);
        return child;
    }
}));

const { installRelease } = await import("../../src/main/release-install");
const { githubApi } = await import("../../src/main/release-lookup");

const URL_EXE = "https://github.com/FJRG2007/polaris/releases/download/terminal-v0.2026.12.01.10.30.oss_01/PolarisTerminalSetup.exe";
const BODY = new TextEncoder().encode("an installer");
const DIGEST = createHash("sha256").update(BODY).digest("hex");

function answer(digest: string | null, size = BODY.byteLength) {
    return vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.startsWith("https://api.github.com/"))
            return new Response(JSON.stringify({ assets: [{ name: "PolarisTerminalSetup.exe", size, browser_download_url: URL_EXE, digest: digest && `sha256:${digest}` }] }));
        const res = new Response(BODY);
        Object.defineProperty(res, "url", { value: "https://release-assets.githubusercontent.com/file" });
        return res;
    });
}

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const arch = Object.getOwnPropertyDescriptor(process, "arch")!;

beforeEach(() => {
    githubApi.reset();
    downloads = mkdtempSync(join(tmpdir(), "release-install-"));
    spawned.length = 0;
    exitCode = 0;
    Object.defineProperty(process, "platform", { value: "win32" });
    Object.defineProperty(process, "arch", { value: "x64" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
    Object.defineProperty(process, "platform", platform);
    Object.defineProperty(process, "arch", arch);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(downloads, { recursive: true, force: true });
});

describe("installing a release file", () => {
    it("downloads, checks and runs the installer, reporting each step", async () => {
        vi.stubGlobal("fetch", answer(DIGEST));
        const steps: string[] = [];
        const result = await installRelease({ url: URL_EXE }, (progress) => steps.push(progress.step));
        expect(result).toEqual({ ok: true, outcome: "installed", file: "PolarisTerminalSetup.exe" });
        expect(readdirSync(downloads)).toEqual(["PolarisTerminalSetup.exe"]);
        expect(spawned).toHaveLength(1);
        expect(spawned[0]?.file).toBe(join(downloads, "PolarisTerminalSetup.exe"));
        expect(spawned[0]?.args).toEqual(["/SP-", "/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART"]);
        expect(spawned[0]?.options.shell).toBeUndefined();
        expect(spawned[0]?.options.windowsHide).toBe(false);
        expect(steps[0]).toBe("download");
        expect(steps).toContain("verify");
        expect(steps.at(-1)).toBe("install");
    });

    it("deletes a file whose SHA-256 does not match and never starts it", async () => {
        vi.stubGlobal("fetch", answer("b".repeat(64)));
        const result = await installRelease({ url: URL_EXE }, () => undefined);
        expect(result).toEqual({ ok: false, reason: "checksum" });
        expect(readdirSync(downloads)).toEqual([]);
        expect(spawned).toHaveLength(0);
    });

    it("checks the size where GitHub lists no digest", async () => {
        vi.stubGlobal("fetch", answer(null, BODY.byteLength + 1));
        expect(await installRelease({ url: URL_EXE }, () => undefined)).toEqual({ ok: false, reason: "checksum" });
        expect(existsSync(join(downloads, "PolarisTerminalSetup.exe"))).toBe(false);
    });

    it("tells a cancelled installer from a failed one", async () => {
        vi.stubGlobal("fetch", answer(DIGEST));
        exitCode = 2;
        expect(await installRelease({ url: URL_EXE }, () => undefined)).toEqual({ ok: false, reason: "cancelled" });
        exitCode = 1;
        expect(await installRelease({ url: URL_EXE }, () => undefined)).toEqual({ ok: false, reason: "install" });
    });

    it("refuses a link it does not take without fetching anything", async () => {
        const fetch = answer(DIGEST);
        vi.stubGlobal("fetch", fetch);
        const result = await installRelease({ url: "https://evil.example/PolarisTerminalSetup.exe" }, () => undefined);
        expect(result).toEqual({ ok: false, reason: "unsupported" });
        expect(fetch).not.toHaveBeenCalled();
    });

    it("installs from the release's list of files when the API refuses, checking its digest", async () => {
        const path = new URL(URL_EXE).pathname;
        for (const [digest, outcome] of [[DIGEST, "installed"], ["b".repeat(64), "checksum"]] as const) {
            githubApi.reset();
            vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
                const url = String(input);
                if (url.startsWith("https://api.github.com/")) return new Response("", { status: 403 });
                if (url.includes("/releases/expanded_assets/")) return new Response(`<a href="${path}">file</a> sha256:${digest}`);
                if (init?.method === "HEAD") return new Response(null, { headers: { "content-length": String(BODY.byteLength) } });
                const res = new Response(BODY);
                Object.defineProperty(res, "url", { value: "https://release-assets.githubusercontent.com/file" });
                return res;
            }));
            const result = await installRelease({ url: URL_EXE }, () => undefined);
            expect(result.ok ? result.outcome : result.reason).toBe(outcome);
        }
    });

    it("answers offline when the release cannot be looked up", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => {
            throw new TypeError("fetch failed");
        }));
        expect(await installRelease({ url: URL_EXE }, () => undefined)).toEqual({ ok: false, reason: "offline" });
    });
});
