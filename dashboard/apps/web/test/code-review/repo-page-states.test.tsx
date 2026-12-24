// @vitest-environment jsdom

/**
 * A repository's pages while they load and when the address leads nowhere: the
 * loading state keeps the way back and the shape of a section, and a missing
 * repository says so with a way back to the list instead of a bare 404.
 */

import { MessagesWrapper } from "../setup/i18n";
import { webCatalogs } from "../../messages";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async (namespace: string) => {
        const messages = webCatalogs.pick("en-US", [namespace])[namespace] as Record<
            string,
            unknown
        >;
        return (key: string) =>
            key
                .split(".")
                .reduce<unknown>(
                    (at, part) => (at as Record<string, unknown>)?.[part],
                    messages
                ) as string;
    }
}));
vi.mock("next/link", () => ({
    default: ({ href, children }: { href: string; children: React.ReactNode }) => (
        <a href={href}>{children}</a>
    )
}));

import Loading from "@/app/(app)/polar/code-review/repositories/[repoId]/loading";
import RepoNotFound from "@/app/(app)/polar/code-review/repositories/[repoId]/not-found";

afterEach(cleanup);

describe("repository page states", () => {
    it("shows the way back while the repository loads", async () => {
        render(await Loading(), { wrapper: MessagesWrapper });
        expect(screen.getByText("Code review")).toBeTruthy();
    });

    it("says the repository is gone and leads back to the list", async () => {
        render(await RepoNotFound(), { wrapper: MessagesWrapper });
        const back = screen.getByRole("link");
        expect(back.getAttribute("href")).toBe("/polar/code-review/repositories");
        expect(
            screen.getByText(webCatalogs.pick("en-US", ["agents"]).agents.repoPage.missing.title)
        ).toBeTruthy();
    });
});

describe("the repository overview", () => {
    it("has a label and a line for every section a repository has, in both languages", async () => {
        const { REPO_SECTIONS } =
            await import("@/app/(app)/polar/code-review/repositories/[repoId]/sections");
        const camel = (id: string) => id.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
        for (const locale of ["en-US", "es-ES"] as const) {
            const page = (
                webCatalogs.pick(locale, ["agents"]).agents as {
                    repoPage: { sections: Record<string, string>; intros: Record<string, string> };
                }
            ).repoPage;
            for (const id of REPO_SECTIONS) {
                expect(page.sections[id], `${locale} label ${id}`).toBeTruthy();
                expect(page.intros[camel(id)], `${locale} intro ${id}`).toBeTruthy();
            }
        }
    });
});
