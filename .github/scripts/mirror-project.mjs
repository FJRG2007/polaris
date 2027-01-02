#!/usr/bin/env node
/**
 * Check the mirror's project before writing to it (docs/mirrors.md), and set
 * what a mirror needs.
 *
 *   MIRROR_PROJECT=... MIRROR_TOKEN=... node .github/scripts/mirror-project.mjs
 *
 * Issues, merge requests and pipelines are switched off there: a copy that is
 * overwritten from GitHub must not collect work of its own. Fails when the
 * token is about to expire, because a mirror that quietly stopped is found out
 * on the day it is needed.
 *
 * Writes the token's username to GITHUB_OUTPUT, which the registry login needs,
 * or `off=true` when there is no token: the mirror is not set up yet.
 */

import { resolve } from "node:path";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gitlabFromEnv } from "./mirror-gitlab.mjs";

const EXPIRY_NOTICE_DAYS = 21;

const SETTINGS = {
    issues_access_level: "disabled",
    merge_requests_access_level: "disabled",
    builds_access_level: "disabled",
    wiki_access_level: "disabled",
    snippets_access_level: "disabled"
};

/** Whole days until a token expires, or null when it does not. */
export function daysLeft(expiresAt, now = new Date()) {
    return expiresAt ? Math.floor((Date.parse(`${expiresAt}T00:00:00Z`) - now.getTime()) / 86_400_000) : null;
}

export async function prepareProject(gitlab, { now = new Date(), log = console.log } = {}) {
    const project = await gitlab.json("GET", "");
    if (!project) throw new Error(`the token cannot see a project at ${gitlab.project}`);
    if (project.visibility !== "public") throw new Error(`${gitlab.project} is ${project.visibility}; a mirror nobody can read is no use to them`);
    const changes = Object.fromEntries(Object.entries(SETTINGS).filter(([key, value]) => project[key] !== undefined && project[key] !== value));
    if (Object.keys(changes).length > 0) {
        await gitlab.json("PUT", "", changes);
        log(`switched off: ${Object.keys(changes).join(", ")}`);
    }
    const user = await gitlab.json("GET", `${gitlab.api}/user`);
    const token = await gitlab.json("GET", `${gitlab.api}/personal_access_tokens/self`);
    const days = daysLeft(token?.expires_at, now);
    const expiry = days !== null && days <= EXPIRY_NOTICE_DAYS ? `the mirror's token expires in ${days} days (${token.expires_at})` : null;
    return { username: user?.username ?? "oauth2", expiry };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const output = (text) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, text);
    if (!process.env.MIRROR_TOKEN) {
        console.log("::notice::The mirror is off: the secret GITLAB_MIRROR_TOKEN is not set");
        output("off=true\n");
        process.exit(0);
    }
    try {
        const { username, expiry } = await prepareProject(gitlabFromEnv());
        output(`username=${username}\nready=true\n`);
        if (expiry) throw new Error(expiry);
    } catch (error) {
        console.error(`::error::${error.message}`);
        process.exitCode = 1;
    }
}
