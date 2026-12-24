/**
 * The key the dashboard and the standalone remote desktop gateway share.
 *
 * It lives on a volume because an install updated from the button never gets a
 * new `.env` value, so what is asserted is that the file appears by itself, is
 * never replaced once it exists, is never the auth secret, and is readable only
 * by its owner.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";

const dir = await mkdtemp(join(tmpdir(), "polaris-desktop-gateway-"));

const { desktopGatewaySecretFile, ensureDesktopGatewayKey, forgetDesktopGatewayKey } = await import(
    "@/lib/remote-desktops-gateway-key"
);

beforeEach(async () => {
    forgetDesktopGatewayKey();
    process.env.POLARIS_DESKTOP_GATEWAY_DIR = await mkdtemp(join(dir, "run-"));
});

describe("the remote desktop gateway key", () => {
    it("mints one when there is none", async () => {
        const key = await ensureDesktopGatewayKey();
        expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect((await readFile(desktopGatewaySecretFile(), "utf8")).trim()).toBe(key);
    });

    it("is never the auth secret", async () => {
        process.env.POLARIS_AUTH_SECRET = "the-instance-auth-secret";
        expect(await ensureDesktopGatewayKey()).not.toBe("the-instance-auth-secret");
    });

    it.skipIf(process.platform === "win32")("writes it where only the owner can read it", async () => {
        await ensureDesktopGatewayKey();
        expect((await stat(desktopGatewaySecretFile())).mode & 0o077).toBe(0);
    });

    it("never replaces one that is already there", async () => {
        await writeFile(desktopGatewaySecretFile(), "already-here\n", "utf8");
        expect(await ensureDesktopGatewayKey()).toBe("already-here");
        expect((await readFile(desktopGatewaySecretFile(), "utf8")).trim()).toBe("already-here");
    });

    it("gives two dashboards starting together one key", async () => {
        const first = ensureDesktopGatewayKey();
        forgetDesktopGatewayKey();
        const second = ensureDesktopGatewayKey();
        const [a, b] = await Promise.all([first, second]);
        expect(a).toBeTruthy();
        expect(a).toBe(b);
    });

    it("replaces an empty file, which holds no key anybody could be using", async () => {
        await writeFile(desktopGatewaySecretFile(), "", "utf8");
        const key = await ensureDesktopGatewayKey();
        expect(key).toBeTruthy();
        expect((await readFile(desktopGatewaySecretFile(), "utf8")).trim()).toBe(key);
    });

    it("never overwrites a key file it could not read", async () => {
        await mkdir(desktopGatewaySecretFile(), { recursive: true });
        expect(await ensureDesktopGatewayKey()).toBeNull();
        expect((await stat(desktopGatewaySecretFile())).isDirectory()).toBe(true);
    });

    it.skipIf(process.platform === "win32")("takes the other bits off a key it only read", async () => {
        await writeFile(desktopGatewaySecretFile(), "seeded\n", { encoding: "utf8", mode: 0o644 });
        expect(await ensureDesktopGatewayKey()).toBe("seeded");
        expect((await stat(desktopGatewaySecretFile())).mode & 0o077).toBe(0);
    });

    it("answers null rather than throwing when there is no volume", async () => {
        process.env.POLARIS_DESKTOP_GATEWAY_DIR = join(dir, "no-such-directory");
        expect(await ensureDesktopGatewayKey()).toBeNull();
    });
});
