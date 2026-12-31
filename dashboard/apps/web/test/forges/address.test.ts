import { describe, expect, it } from "vitest";
import {
    forgeAddress,
    repositoryKey,
    repositoryName,
    repositoryOn,
    shortRepositoryName
} from "@/lib/forges/address";

const gitlab = { kind: "gitlab", base: "https://gitlab.example.com" } as const;
const gitea = { kind: "gitea", base: "https://example.com/git" } as const;

describe("a server's address", () => {
    it("is kept in one form", () => {
        expect(forgeAddress(" git.example.com/ ")).toBe("https://git.example.com");
        expect(forgeAddress("https://example.com/git/")).toBe("https://example.com/git");
        expect(forgeAddress("https://Git.Example.com:8443")).toBe("https://git.example.com:8443");
    });

    it("takes http only on a private network", () => {
        expect(forgeAddress("http://192.168.1.20:3000")).toBe("http://192.168.1.20:3000");
        expect(forgeAddress("http://gitea.local:3000")).toBe("http://gitea.local:3000");
        expect(forgeAddress("http://gitea:3000")).toBe("http://gitea:3000");
        expect(forgeAddress("http://git.example.com")).toBeNull();
        expect(forgeAddress("http://203.0.113.9")).toBeNull();
    });

    it("refuses anything that is not one", () => {
        for (const bad of ["", "ftp://x.example", "https://u:p@x.example", "https://x.example/?a=1", "a b"])
            expect(forgeAddress(bad)).toBeNull();
    });
});

describe("the repository an address names", () => {
    it("keeps GitLab's nested groups and drops the page", () => {
        expect(repositoryOn(gitlab, "https://gitlab.example.com/a/b/c.git")).toBe("a/b/c");
        expect(repositoryOn(gitlab, "https://gitlab.example.com/a/b/c/-/tree/main/src")).toBe("a/b/c");
    });

    it("reads a server under a path", () => {
        expect(repositoryOn(gitea, "https://example.com/git/me/app/src/branch/main")).toBe("me/app");
        expect(repositoryOn(gitea, "https://example.com/gitother/me/app")).toBeNull();
        expect(repositoryOn(gitea, "https://example.com/me/app")).toBeNull();
    });

    // What hangs on this is whether the token is sent.
    it("never takes another server for this one", () => {
        for (const other of [
            "https://gitlab.example.com.evil.example/a/b",
            "https://evil.example/gitlab.example.com/a/b",
            "http://gitlab.example.com/a/b",
            "https://gitlab.example.com:444/a/b",
            "https://gitlab.example.com@evil.example/a/b"
        ])
            expect(repositoryOn(gitlab, other)).toBeNull();
    });

    it("refuses names that are not a repository's", () => {
        expect(repositoryOn(gitlab, "https://gitlab.example.com/only")).toBeNull();
        expect(repositoryOn(gitlab, "https://gitlab.example.com/a/%2e%2e%2fb")).toBeNull();
    });
});

describe("a repository's name", () => {
    it("is the same from its address and from its server", () => {
        expect(repositoryName("https://gitlab.example.com/A/b/C.git")).toBe(
            repositoryKey(gitlab, "A/b/C")
        );
        expect(repositoryName("https://example.com/git/me/app/")).toBe(repositoryKey(gitea, "me/app"));
    });

    it("stays owner/repo on GitHub", () => {
        expect(repositoryName("https://github.com/Acme/Web.git")).toBe("acme/web");
        expect(shortRepositoryName("acme/web")).toBe("acme/web");
        expect(shortRepositoryName("gitlab.example.com/a/b/c")).toBe("a/b/c");
        expect(repositoryName("not an address")).toBeNull();
    });
});
