/**
 * Preloaded by prune-releases.test.mjs (`node --import`) in place of GitHub:
 * answers the release list from PRUNE_FIXTURE and the Latest release from
 * PRUNE_LATEST, and fails on anything but a read, so a dry run that tried to
 * delete would exit non-zero.
 */

import { readFileSync } from "node:fs";

const releases = JSON.parse(readFileSync(process.env.PRUNE_FIXTURE, "utf8"));
const latest = process.env.PRUNE_LATEST || null;

globalThis.fetch = async (url, { method = "GET" } = {}) => {
    if (method !== "GET") throw new Error(`Unexpected ${method} ${url}`);
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/releases/latest")) {
        return latest ? Response.json({ tag_name: latest }) : new Response(null, { status: 404 });
    }
    if (pathname.endsWith("/releases")) return Response.json(searchParams.get("page") === "1" ? releases : []);
    return new Response(null, { status: 404 });
};
