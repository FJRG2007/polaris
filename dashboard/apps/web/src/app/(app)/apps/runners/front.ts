/** The rows of the front page, as the server sends them and the tab keeps them. */

import type { ServedRepo } from "@/lib/runners/served-repos";

export const PAGE = 25;

export type FrontRepo = Pick<ServedRepo, "key" | "repo" | "running" | "queued"> & { up: boolean; trouble: boolean };

export function pageOf(repos: readonly FrontRepo[], asked: { q?: string | null; page?: string | null }) {
    const query = (asked.q ?? "").trim().slice(0, 140);
    const found = repos.filter((repo) => repo.key.toLowerCase().includes(query.toLowerCase()));
    const pages = Math.max(1, Math.ceil(found.length / PAGE));
    const page = Math.min(pages, Math.max(1, Math.trunc(Number(asked.page)) || 1));
    return { query, found, pages, page, shown: found.slice((page - 1) * PAGE, page * PAGE) };
}
