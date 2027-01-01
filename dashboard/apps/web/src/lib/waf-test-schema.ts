/**
 * A made-up request, as the rule tester takes it. Shared by the form and the server.
 */

import { z } from "zod";
import { isIpAddress, WAF_SCOPE_TYPES } from "@polaris/core";

export const WAF_TEST_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

const HEADER = /^([!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}):[ \t]*(.{0,1000})$/;

/** `https://app.example.com/path?query`, or only the path. Null when it is neither. */
export function testedAddress(text: string): { host: string | null; path: string; query: string } | null {
    const wanted = text.trim();
    if (/\s/.test(wanted)) return null;
    const whole = /^https?:\/\//i.test(wanted)
        ? wanted
        : wanted.startsWith("/") && !wanted.startsWith("//")
          ? `http://path.invalid${wanted}`
          : null;
    if (!whole) return null;
    try {
        const url = new URL(whole);
        return {
            host: whole === wanted ? url.host : null,
            path: url.pathname,
            query: url.search.replace(/^\?/, "")
        };
    } catch {
        return null;
    }
}

/** `name: value` lines, by lowercase name. Null when a line is not one. */
export function testedHeaders(text: string): Map<string, string> | null {
    const headers = new Map<string, string>();
    for (const line of text.split(/\r?\n/)) {
        if (line.trim() === "") continue;
        const parts = HEADER.exec(line.trim());
        if (!parts?.[1]) return null;
        headers.set(parts[1].toLowerCase(), (parts[2] ?? "").trim());
    }
    return headers;
}

export const wafTestSchema = z.object({
    scopeType: z.enum(WAF_SCOPE_TYPES),
    scopeId: z.string().max(80),
    url: z.string().trim().min(1).max(4000).refine((value) => testedAddress(value) !== null),
    method: z.enum(WAF_TEST_METHODS),
    ip: z.string().trim().max(45).refine((value) => isIpAddress(value)),
    userAgent: z.string().trim().max(1000),
    headers: z.string().max(8000).refine((value) => testedHeaders(value) !== null)
});

export type WafTestInput = z.infer<typeof wafTestSchema>;
