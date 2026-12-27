import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../../..");
const compose = readFileSync(resolve(root, "docker/docker-compose.yml"), "utf8");
const tag = readFileSync(resolve(root, "postgres/TAG"), "utf8").trim();
const dockerfile = readFileSync(resolve(root, "postgres/Dockerfile"), "utf8");

describe("the database image an install runs", () => {
    it("is Polaris's own postgres build, at the tag it publishes", () => {
        const image = /^ {4}image: (\S+)$/m.exec(compose.split("\n  postgres:\n")[1] ?? "")?.[1];
        expect(image).toBe(`ghcr.io/fjrg2007/polaris-postgres:${tag}`);
    });

    it("builds on the same postgres release the tag names", () => {
        const base = /^FROM postgres:(\S+)/m.exec(dockerfile)?.[1];
        expect(tag.startsWith(`${base}-`)).toBe(true);
    });
});
