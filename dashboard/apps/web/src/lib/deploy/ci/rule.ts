/**
 * A repository whose pipelines may deploy a project without a stored key.
 *
 * Pure, so the form checks what is typed with the rule the server applies.
 */

import { z } from "zod";
import { forgeAddress, GITLAB_COM } from "@/lib/forges/address";

export const CI_PROVIDERS = ["github", "gitlab"] as const;
export type CiProvider = (typeof CI_PROVIDERS)[number];

const GITHUB_COM = "https://github.com";
export const CI_HOME: Record<CiProvider, string> = { github: GITHUB_COM, gitlab: GITLAB_COM };

/** What a job asks its CI to address its identity to. Per project, so a token
 *  made for one says nothing to another, on this Polaris or any other. */
const AUDIENCE = "polaris-deploy:";
export const ciAudience = (projectId: string) => `${AUDIENCE}${projectId}`;

/** The project a token's audience names, among whatever it was addressed to. */
export function audienceProject(audience: unknown): string | null {
    const all: unknown[] = Array.isArray(audience) ? audience : [audience];
    for (const one of all) {
        if (typeof one !== "string" || !one.startsWith(AUDIENCE)) continue;
        const id = one.slice(AUDIENCE.length);
        if (z.string().uuid().safeParse(id).success) return id.toLowerCase();
    }
    return null;
}

/**
 * Who signs a server's identities, as they name themselves. GitHub's own signs
 * from a host apart, an enterprise on ghe.com from its own one, and one somebody
 * runs themselves from a path on it.
 */
export function ciIssuer(provider: CiProvider, base: string): string {
    if (provider === "gitlab") return base;
    if (base === GITHUB_COM) return "https://token.actions.githubusercontent.com";
    const { hostname } = new URL(base);
    return hostname.endsWith(".ghe.com")
        ? `https://token.actions.${hostname}`
        : `${base}/_services/token`;
}

const SEGMENT = /^[A-Za-z0-9_.][A-Za-z0-9_.+-]*$/;
const WITH_HOST = /^(?:https?:\/\/|(?:www\.)?(?:github|gitlab)\.com\/)/i;

/**
 * Where a repository is, from what was typed: `owner/name`, or the address of any
 * page in it, which also says the server. `address` is the server of a bare name.
 */
export function ciRepository(
    provider: CiProvider,
    typed: string,
    address = ""
): { base: string; repository: string } | null {
    const text = typed.trim().replace(/^git@([^:/]+):/, "https://$1/");
    let base = forgeAddress(address || CI_HOME[provider]);
    let path = text;
    if (WITH_HOST.test(text)) {
        let url: URL;
        try {
            url = new URL(/^https?:/i.test(text) ? text : `https://${text}`);
        } catch {
            return null;
        }
        const whole = `${url.origin.replace("//www.", "//")}${url.pathname}`;
        // A server kept under a path is only known by its address.
        if (base === null || !whole.startsWith(`${base}/`)) base = new URL(whole).origin;
        path = whole.slice(base.length);
    }
    // Whose keys are read decides who may deploy, so never over plain HTTP.
    if (!base?.startsWith("https://")) return null;
    let parts = path.split("/").filter(Boolean);
    if (provider === "github") parts = parts.slice(0, 2);
    else if (parts.includes("-")) parts = parts.slice(0, parts.indexOf("-"));
    const last = parts.pop()?.replace(/\.git$/i, "");
    if (!last || parts.length === 0) return null;
    parts.push(last);
    if (!parts.every((one) => SEGMENT.test(one) && !/^\.+$/.test(one))) return null;
    return { base, repository: parts.join("/").toLowerCase() };
}

/** A branch's or an environment's name, which may be left out. */
const optionalName = z
    .string()
    .trim()
    .max(255)
    .refine((name) => ![...name].some((one) => one < " " || one === "\u007f"))
    .default("");

export const ciRuleSchema = z
    .object({
        projectId: z.string().uuid(),
        provider: z.enum(CI_PROVIDERS),
        address: z.string().trim().max(512).default(""),
        repository: z.string().trim().min(1).max(1024),
        branch: optionalName,
        environment: optionalName
    })
    .transform((value, context) => {
        const { projectId, provider, environment } = value;
        const found = ciRepository(provider, value.repository, value.address);
        const elsewhere = CI_HOME[provider === "github" ? "gitlab" : "github"];
        if (!found || found.base === elsewhere) {
            context.addIssue({ code: "custom", path: ["repository"], message: "repository" });
            return z.NEVER;
        }
        const branch = value.branch.replace(/^refs\/heads\//, "");
        return { projectId, provider, branch, environment, ...found };
    });

export type CiRule = z.output<typeof ciRuleSchema>;
