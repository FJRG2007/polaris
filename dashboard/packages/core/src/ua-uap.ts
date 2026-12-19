/**
 * Reading a user-agent with the ua-parser/uap-core rule tables (Apache-2.0, see
 * `uap-core-data.ts`). Only used for what the hand-written reading in
 * `user-agent.ts` cannot say: the device's brand and model, the long tail of
 * browsers and systems, and crawlers that announce themselves as a device.
 */

import { UAP_BROWSERS, UAP_DEVICES, UAP_SYSTEMS, type UapRule } from "./uap-core-data.js";

export interface UapReading {
    readonly browser: string | null;
    readonly browserVersion: string | null;
    readonly os: string | null;
    readonly osVersion: string | null;
    readonly deviceFamily: string | null;
    readonly brand: string | null;
    readonly model: string | null;
}

interface Compiled {
    readonly regex: RegExp;
    readonly rule: UapRule;
}

/** A user-agent is a header; read a bounded amount of it. */
const MAX_AGENT = 512;
const CACHE_SIZE = 500;

const compile = (rules: readonly UapRule[]): Compiled[] =>
    rules.map((rule) => ({ regex: new RegExp(rule[0], rule[1]), rule }));

let browsers: Compiled[] | null = null;
let systems: Compiled[] | null = null;
let devices: Compiled[] | null = null;

const cache = new Map<string, UapReading>();

/** `$1` in a replacement is the first capture group. */
function fill(template: string, match: RegExpExecArray): string {
    return template.replace(/\$(\d)/g, (_, n: string) => match[Number(n)] ?? "").trim();
}

function first(list: Compiled[], agent: string): { match: RegExpExecArray; rule: UapRule } | null {
    for (const entry of list) {
        const match = entry.regex.exec(agent);
        if (match) return { match, rule: entry.rule };
    }
    return null;
}

/** The family the rule names, or the first capture group when it names none. */
function family(hit: { match: RegExpExecArray; rule: UapRule } | null): string | null {
    if (!hit) return null;
    const named = hit.rule[2] ? fill(hit.rule[2], hit.match) : (hit.match[1] ?? "").trim();
    return named && named !== "Other" ? named : null;
}

/** "14" or "14.2" from the rule's own numbers: replacement text, else the capture groups. */
function version(hit: { match: RegExpExecArray; rule: UapRule } | null, groups: readonly number[]): string | null {
    if (!hit) return null;
    const parts: string[] = [];
    for (const [index, group] of groups.entries()) {
        const replaced = index === 0 ? hit.rule[3] : hit.rule[4];
        const value = replaced || hit.match[group];
        if (!value) break;
        parts.push(value);
    }
    return parts.length > 0 ? parts.join(".") : null;
}

function brandOrNull(value: string): string | null {
    const trimmed = value.trim();
    return trimmed && trimmed !== "Generic" ? trimmed : null;
}

export function readUap(userAgent: string): UapReading {
    const agent = userAgent.slice(0, MAX_AGENT);
    const cached = cache.get(agent);
    if (cached) return cached;

    browsers ??= compile(UAP_BROWSERS);
    systems ??= compile(UAP_SYSTEMS);
    devices ??= compile(UAP_DEVICES);

    const browserHit = first(browsers, agent);
    const systemHit = first(systems, agent);
    const deviceHit = first(devices, agent);

    let deviceFamily: string | null = null;
    let brand: string | null = null;
    let model: string | null = null;
    if (deviceHit) {
        const { match, rule } = deviceHit;
        const named = rule[2] ? fill(rule[2], match) : (match[1] ?? "").trim();
        deviceFamily = named && named !== "Other" ? named : null;
        brand = rule[3] ? brandOrNull(fill(rule[3], match)) : null;
        model = rule[4] ? fill(rule[4], match) : deviceFamily;
        if (model === "") model = null;
        // A rule that names only the family has the family for a model.
        if (!model && deviceFamily && deviceFamily !== brand) model = deviceFamily;
    }

    const reading: UapReading = {
        browser: family(browserHit),
        browserVersion: version(browserHit, [2]),
        os: family(systemHit),
        osVersion: version(systemHit, [2, 3]),
        deviceFamily,
        brand,
        model
    };
    if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value as string);
    cache.set(agent, reading);
    return reading;
}
