/**
 * The updates scan: an image service is behind when its tag moved since the
 * release was first seen, a repository service when its branch has commits the
 * release does not, and a registry that cannot be read is never read as current.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { deployApplication, deployFreshness, findMany, update, updateMany, resolveRegistryLogin } = vi.hoisted(() => ({
    updateMany: vi.fn(async (_query: unknown) => ({ count: 1 })),
    resolveRegistryLogin: vi.fn(async (): Promise<unknown> => null),
    deployApplication: vi.fn(async () => "dep-new"),
    deployFreshness: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(async () => undefined)
}));
vi.mock("@polaris/db", () => ({ prisma: { application: { findMany, update, updateMany } } }));
vi.mock("@/lib/registry-credential-service", () => ({ resolveRegistryLogin }));
vi.mock("@/lib/deploy-service", () => ({ deployApplication }));
vi.mock("@/lib/deploy/freshness", () => ({ deployFreshness }));

const { checkService, hasUpdate, scanServiceUpdates, splitImageRef } = await import("@/lib/deploy/update-scan");

const NOW = new Date("2026-09-10T12:00:00Z");
const image = (ref: string) => ({
    id: "app-1",
    sourceType: "image",
    sourceConfig: JSON.stringify({ imageRef: ref }),
    currentDeploymentId: "dep-1"
});

describe("splitImageRef", () => {
    it("reads the tag, defaults to latest, and leaves a registry port alone", () => {
        expect(splitImageRef("nginx")).toEqual({ image: "nginx", tag: "latest" });
        expect(splitImageRef("ghcr.io/acme/api:v2")).toEqual({ image: "ghcr.io/acme/api", tag: "v2" });
        expect(splitImageRef("localhost:5000/api")).toEqual({ image: "localhost:5000/api", tag: "latest" });
    });

    it("skips an image pinned by digest, which cannot move", () => {
        expect(splitImageRef("nginx@sha256:abc")).toBeNull();
    });
});

describe("checking an image service", () => {
    it("takes a release seen for the first time to run what its tag is now", async () => {
        const check = await checkService(image("nginx:1.27"), null, NOW, async () => "sha256:a");
        expect(check).toMatchObject({ kind: "image", baseline: "sha256:a", latest: "sha256:a" });
        expect(hasUpdate(check)).toBe(false);
    });

    it("finds an update once the tag points somewhere else", async () => {
        const first = await checkService(image("nginx:1.27"), null, NOW, async () => "sha256:a");
        const later = await checkService(image("nginx:1.27"), first, NOW, async () => "sha256:b");
        expect(later).toMatchObject({ baseline: "sha256:a", latest: "sha256:b" });
        expect(hasUpdate(later)).toBe(true);
    });

    it("starts over for a new release", async () => {
        const behind = await checkService(image("nginx:1.27"), null, NOW, async () => "sha256:a");
        const redeployed = await checkService(
            { ...image("nginx:1.27"), currentDeploymentId: "dep-2" },
            { ...behind!, latest: "sha256:b" },
            NOW,
            async () => "sha256:b"
        );
        expect(redeployed).toMatchObject({ deploymentId: "dep-2", baseline: "sha256:b" });
        expect(hasUpdate(redeployed)).toBe(false);
    });

    it("never reports a registry it could not read as current or as behind", async () => {
        const check = await checkService(image("private.example.com/app:1"), null, NOW, async () => {
            throw new Error("401");
        });
        expect(check?.error).toBeTruthy();
        expect(hasUpdate(check)).toBe(false);
    });
});

describe("following an image", () => {
    const row = (updateImage: boolean, updateCheck: unknown) => ({
        ...image("nginx:1.27"),
        updateImage,
        updateCheck: updateCheck ? JSON.stringify(updateCheck) : null,
        environment: { project: { ownerId: "owner" } }
    });
    const stored = () => {
        const [call] = update.mock.calls.at(-1) as unknown as [{ data: { updateCheck: string } }];
        return JSON.parse(call.data.updateCheck) as Record<string, unknown>;
    };
    const behind = {
        deploymentId: "dep-1",
        kind: "image",
        baseline: "sha256:a",
        latest: "sha256:a",
        checkedAt: NOW.toISOString()
    };
    const pass = async (one: ReturnType<typeof row>, digest: string) => {
        findMany.mockResolvedValueOnce([one]);
        await scanServiceUpdates(NOW, async () => digest);
    };

    it("deploys a new version once, and one that failed not until the next", async () => {
        await pass(row(true, behind), "sha256:b");
        expect(deployApplication).toHaveBeenCalledExactlyOnceWith("app-1", "owner", null, {
            trigger: "image"
        });
        await pass(row(true, stored()), "sha256:b");
        expect(deployApplication).toHaveBeenCalledOnce();
        await pass(row(true, stored()), "sha256:c");
        expect(deployApplication).toHaveBeenCalledTimes(2);
    });

    it("leaves one that did not ask for it, and asks again for one that was busy", async () => {
        deployApplication.mockClear();
        await pass(row(false, behind), "sha256:b");
        expect(deployApplication).not.toHaveBeenCalled();
        deployApplication.mockRejectedValueOnce(new Error("moving"));
        await pass(row(true, behind), "sha256:b");
        expect(stored().tried).toBeNull();
        await pass(row(true, stored()), "sha256:b");
        expect(deployApplication).toHaveBeenCalledTimes(2);
    });
});

describe("a whole pass", () => {
    beforeEach(() => void update.mockClear());

    it("asks the registry once per image and tag, however many services run it", async () => {
        const row = (id: string, ref: string) => ({ ...image(ref), id, currentDeploymentId: `dep-${id}`, updateCheck: null });
        findMany.mockResolvedValueOnce([
            row("a", "nginx:1.27"),
            row("b", "docker.io/library/nginx:1.27"),
            row("c", "library/nginx:1.27"),
            row("d", "nginx:1.28"),
            row("e", "ghcr.io/acme/api:v2")
        ]);
        const readDigest = vi.fn(async (_image: string, tag: string) => `sha256:${tag}`);

        await expect(scanServiceUpdates(NOW, readDigest)).resolves.toEqual({ checked: 5, updates: 0 });
        expect(readDigest).toHaveBeenCalledTimes(3);
        expect(update).toHaveBeenCalledTimes(5);
    });

    it("does not ask again in the same pass for an image the registry refused", async () => {
        const row = (id: string) => ({ ...image("nginx:1.27"), id, currentDeploymentId: `dep-${id}`, updateCheck: null });
        findMany.mockResolvedValueOnce([row("a"), row("b")]);
        const readDigest = vi.fn(async () => {
            throw new Error("toomanyrequests");
        });

        await scanServiceUpdates(NOW, readDigest);
        expect(readDigest).toHaveBeenCalledTimes(1);
    });
});

describe("checking a repository service", () => {
    it("is behind when its branch has commits the release does not", async () => {
        deployFreshness.mockResolvedValueOnce({ branch: "main", behindBy: 3, compareUrl: null });
        const check = await checkService(
            { id: "app-2", sourceType: "nixpacks", sourceConfig: "{}", currentDeploymentId: "dep-9" },
            null,
            NOW
        );
        expect(check).toMatchObject({ kind: "git", behindBy: 3, branch: "main" });
        expect(hasUpdate(check)).toBe(true);
    });
});

describe("following versions of an image", () => {
    const TAGS = ["latest", "1.26.3", "1.27.0", "1.27.1", "1.27.2-alpine", "1.28.0-rc1", "2.0.0"];
    const row = (ref: string, follows: string | null, more: object = {}) => ({
        ...image(ref),
        sourceConfig: JSON.stringify({ imageRef: ref, port: 80 }),
        updateImage: true,
        tagPattern: follows,
        updateCheck: null,
        environment: { project: { ownerId: "owner" } },
        ...more
    });
    const stored = () => {
        const [call] = update.mock.calls.at(-1) as unknown as [{ data: { updateCheck: string } }];
        return JSON.parse(call.data.updateCheck) as Record<string, unknown>;
    };
    const pass = async (one: ReturnType<typeof row>, digest = "sha256:new") => {
        findMany.mockResolvedValueOnce([one]);
        await scanServiceUpdates(NOW, async () => digest, async () => TAGS);
    };
    beforeEach(() => {
        deployApplication.mockClear();
        updateMany.mockClear();
    });

    it("moves to the highest version asked for, keeping the rest of its source", async () => {
        await pass(row("nginx:1.26.3", "1.* !*-*"));
        expect(updateMany).toHaveBeenCalledExactlyOnceWith({
            where: { id: "app-1", sourceConfig: '{"imageRef":"nginx:1.26.3","port":80}' },
            data: { sourceConfig: '{"imageRef":"nginx:1.27.1","port":80}' }
        });
        expect(deployApplication).toHaveBeenCalledOnce();
        expect(stored()).toMatchObject({ next: "nginx:1.27.1", tried: "sha256:new" });
    });

    it("does not start one that failed over and over", async () => {
        await pass(row("nginx:1.26.3", "1.* !*-*"));
        const failed = { ...stored(), next: null, baseline: "sha256:old" };
        await pass(row("nginx:1.27.1", "1.* !*-*", { updateCheck: JSON.stringify(failed) }));
        expect(deployApplication).toHaveBeenCalledOnce();
    });

    it("stays when it is on the newest, and never goes back", async () => {
        await pass(row("nginx:1.27.1", "1.* !*-*"));
        await pass(row("nginx:1.27.9", "1.* !*-*"));
        expect(deployApplication).not.toHaveBeenCalled();
    });

    it("leaves a tag it was not asked to stay on", async () => {
        await pass(row("nginx:latest", "1.26.*"));
        expect(updateMany.mock.calls[0]![0]).toMatchObject({
            data: { sourceConfig: '{"imageRef":"nginx:1.26.3","port":80}' }
        });
    });

    it("puts the tag back when the deploy could not start", async () => {
        deployApplication.mockRejectedValueOnce(new Error("moving"));
        await pass(row("nginx:1.26.3", "1.* !*-*"));
        expect(updateMany).toHaveBeenCalledTimes(2);
        expect(updateMany.mock.calls[1]![0]).toMatchObject({
            data: { sourceConfig: '{"imageRef":"nginx:1.26.3","port":80}' }
        });
        expect(stored().tried).toBeNull();
    });

    it("leaves alone a source somebody changed meanwhile", async () => {
        updateMany.mockResolvedValueOnce({ count: 0 });
        await pass(row("nginx:1.26.3", "1.* !*-*"));
        expect(deployApplication).not.toHaveBeenCalled();
    });

    it("follows only its own tag while it does not update by itself", async () => {
        await pass(row("nginx:1.26.3", "1.*", { updateImage: false }));
        expect(updateMany).not.toHaveBeenCalled();
        expect(stored().next).toBeNull();
    });
});

describe("a registry that wants a login", () => {
    const row = (id: string) => ({
        ...image("registry.example.com/app:1"),
        id,
        updateImage: false,
        tagPattern: null,
        updateCheck: null,
        environment: { project: { ownerId: `owner-${id}` } }
    });
    const readDigest = vi.fn(async (_image: string, _tag: string, login?: { username: string }) => {
        if (!login) throw new Error("401");
        return "sha256:a";
    });
    beforeEach(() => void readDigest.mockClear());

    it("is asked again with the one the service pulls with", async () => {
        resolveRegistryLogin.mockResolvedValueOnce({ username: "me", password: "p", matchesImage: true });
        findMany.mockResolvedValueOnce([row("a"), row("b")]);
        await scanServiceUpdates(NOW, readDigest);
        const checks = (update.mock.calls.slice(-2) as unknown as [{ data: { updateCheck: string } }][]).map(
            ([call]) => JSON.parse(call.data.updateCheck) as { error: string | null }
        );
        // The second service has no login, and is not told what the first one's saw.
        expect(checks[0]!.error).toBeNull();
        expect(checks[1]!.error).toBeTruthy();
    });

    it("is never sent a login kept for another registry", async () => {
        resolveRegistryLogin.mockResolvedValueOnce({ username: "me", password: "p", matchesImage: false });
        findMany.mockResolvedValueOnce([row("a")]);
        await scanServiceUpdates(NOW, readDigest);
        expect(readDigest).toHaveBeenCalledOnce();
    });
});
