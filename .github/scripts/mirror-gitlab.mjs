/**
 * The part of GitLab's API the mirror uses (docs/mirrors.md): the project's
 * settings, its releases, and its generic packages, which hold every file that
 * is not in git or in the container registry.
 */

import { openAsBlob } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const ATTEMPTS = 4;

/** "namespace/project", with subgroups allowed. */
export const PROJECT = /^[A-Za-z0-9_][\w.-]*(\/[A-Za-z0-9_][\w.-]*)+$/;

/** A file name the generic package registry accepts, made from any other. */
export function packageFileName(name) {
    return name.replace(/[^A-Za-z0-9._+-]/g, "-");
}

/** Fetch with a wait and another try for what passes by itself: a dropped
 *  connection, a rate limit, a server error. `init` is built again each time,
 *  because a body can only be read once. */
export async function request(url, init = async () => ({}), { wait = 2000, allow = [] } = {}) {
    for (let attempt = 1; ; attempt++) {
        let problem;
        try {
            const response = await fetch(url, await init());
            if (response.ok || allow.includes(response.status)) return response;
            problem = new Error(`${new URL(url).pathname} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
            if (response.status !== 429 && response.status < 500) problem.final = true;
        } catch (error) {
            problem = error;
        }
        if (problem.final || attempt === ATTEMPTS) throw problem;
        await sleep(wait * attempt ** 2);
    }
}

export class GitLab {
    constructor({ host = "https://gitlab.com", project, token, wait }) {
        if (!PROJECT.test(project ?? "")) throw new Error("the mirror's project has to be written as namespace/project");
        this.host = host;
        this.project = project;
        this.token = token;
        this.wait = wait;
        this.api = `${host}/api/v4`;
        this.base = `${this.api}/projects/${encodeURIComponent(project)}`;
    }

    #call(url, method, { body, headers = {}, allow } = {}) {
        return request(
            url,
            async () => ({
                method,
                headers: { "private-token": this.token, ...headers },
                body: typeof body === "function" ? await body() : body
            }),
            { wait: this.wait, allow }
        );
    }

    /** A JSON answer, or null for a 404. */
    async json(method, path, body) {
        const response = await this.#call(path.startsWith("http") ? path : `${this.base}${path}`, method, {
            allow: [404],
            ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } })
        });
        if (response.status === 404) return null;
        const text = await response.text();
        return text ? JSON.parse(text) : null;
    }

    /** Every item of a paged list. */
    async list(path) {
        const items = [];
        for (let page = 1; ; page++) {
            const part = await this.json("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
            if (!Array.isArray(part)) throw new Error(`${path} is not a list`);
            items.push(...part);
            if (part.length < 100) return items;
        }
    }

    fileUrl(name, version, file) {
        return `${this.base}/packages/generic/${name}/${encodeURIComponent(version)}/${encodeURIComponent(file)}`;
    }

    async uploadFile(name, version, file, path) {
        const response = await this.#call(this.fileUrl(name, version, file), "PUT", { body: () => openAsBlob(path) });
        await response.body?.cancel();
    }

    async uploadText(name, version, file, text) {
        const response = await this.#call(this.fileUrl(name, version, file), "PUT", { body: text });
        await response.body?.cancel();
    }

    /** A stored text file, or null when there is none. */
    async text(name, version, file) {
        const response = await this.#call(this.fileUrl(name, version, file), "GET", { allow: [404] });
        const text = await response.text();
        return response.status === 404 ? null : text;
    }

    /** What anybody gets for that file, with no account: how an install reads it. */
    async publicText(name, version, file) {
        const response = await request(this.fileUrl(name, version, file), undefined, { wait: this.wait });
        return response.text();
    }

    /** The versions stored under a package name, as `{ id, version }`. */
    async packages(name) {
        const found = await this.list(`/packages?package_type=generic&package_name=${encodeURIComponent(name)}`);
        return found.filter((entry) => entry.name === name);
    }

    deletePackage(id) {
        return this.json("DELETE", `/packages/${id}`);
    }

    /** Drop every stored file `keep` does not name, and all but the newest copy
     *  of the ones it does: uploading a name again adds a copy, it replaces none. */
    async tidyPackage(id, keep) {
        const files = await this.list(`/packages/${id}/package_files`);
        const seen = new Set();
        for (const file of files.sort((a, b) => b.id - a.id)) {
            if (keep.has(file.file_name) && !seen.has(file.file_name)) seen.add(file.file_name);
            else await this.json("DELETE", `/packages/${id}/package_files/${file.id}`);
        }
    }
}

/** The mirror this run writes to, from the environment. */
export function gitlabFromEnv(env = process.env) {
    if (!env.MIRROR_TOKEN) throw new Error("MIRROR_TOKEN is not set");
    return new GitLab({ project: env.MIRROR_PROJECT, token: env.MIRROR_TOKEN });
}
