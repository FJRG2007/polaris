/**
 * What Polar's picker offers for an Amazon Bedrock key, and the id each choice
 * is sent to Converse under. Pure.
 *
 * The public index lists a model once per Region and profile
 * (`eu.anthropic...`, `global.anthropic...`) for every Region at once, so a
 * given account is offered ids it cannot call ("The provided model identifier
 * is invalid"). The account's own lists decide instead: ListFoundationModels
 * (`inferenceTypesSupported`: ON_DEMAND is called by its model id,
 * INFERENCE_PROFILE only through a cross-region profile) and
 * ListInferenceProfiles for the Region the key points at.
 *   https://docs.aws.amazon.com/bedrock/latest/APIReference/API_ListFoundationModels.html
 *   https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-support.html
 */

import {
    chatModelId,
    geographyPrefixes,
    profilePrefix,
    type BedrockCatalog
} from "@/lib/marketplace/bedrock";

export interface BedrockChoice {
    /** What Converse is called with: a model id or a profile id. */
    id: string;
    /** The model id without any geography, to find the index's details. */
    baseId: string;
    name: string;
    /** The profile geography it goes through ("eu", "global"), or null for in-Region. */
    via: string | null;
}

const PROFILE_LABELS: Record<string, string> = {
    us: "US",
    "us-gov": "US Gov",
    eu: "EU",
    apac: "APAC",
    global: "Global",
    jp: "JP",
    au: "AU",
    ca: "CA"
};

/** The word the picker shows for a profile's geography. */
export function profileLabel(prefix: string): string {
    return PROFILE_LABELS[prefix] ?? prefix.toUpperCase();
}

const LABEL_SUFFIX = /\s*\((?:US|US Gov|EU|APAC|Global|JP|AU|CA)\)\s*$/i;

function labelled(name: string, via: string | null): string {
    const bare = name.replace(LABEL_SUFFIX, "").trim() || name;
    return via ? `${bare} (${profileLabel(via)})` : bare;
}

/** The model id behind a profile id (`eu.x.y` is `x.y`). */
export function baseModelId(id: string): string {
    return profilePrefix(id) ? id.slice(id.indexOf(".") + 1) : id;
}

/**
 * The models the account can call, each under the id Converse accepts, from
 * its own lists. Models marked LEGACY are not in `entries` already.
 */
export function choicesFromCatalog(catalog: BedrockCatalog, region: string): BedrockChoice[] {
    const seen = new Set<string>();
    const out: BedrockChoice[] = [];
    for (const entry of catalog.entries) {
        const id = chatModelId(entry.modelId, entry.types, catalog.profiles, region);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const via = profilePrefix(id);
        out.push({ id, baseId: entry.modelId, name: labelled(entry.name, via), via });
    }
    return out;
}

/** Models the service serves only through a cross-region profile, by the model
 *  cards: Claude 3.7 and 4+, Nova Premier, Ergo, DeepSeek-R1, Llama 3.2+ and
 *  Pixtral Large. Used only when the account's list cannot be read. */
const PROFILE_ONLY = [
    /^anthropic\.claude-3-7-/,
    /^anthropic\.claude-(?:opus|sonnet|haiku)-[4-9]/,
    /^amazon\.nova-premier/,
    /^amazon\.ergo/,
    /^deepseek\.r1/,
    /^meta\.llama(?:3-[23]|4)/,
    /^mistral\.pixtral-large/
];

/**
 * The index's list for a key whose own list cannot be read: ids of another
 * Region's profile are dropped, and a model known to be profile-only is sent
 * through this Region's profile. Anything else is kept as the index has it.
 */
export function choicesFromIndex(models: ReadonlyArray<{ modelId: string; name: string }>, region: string): BedrockChoice[] {
    const geography = geographyPrefixes(region);
    const callable = new Set([...geography, "global"]);
    const seen = new Set<string>();
    const out: BedrockChoice[] = [];
    for (const model of models) {
        const prefix = profilePrefix(model.modelId);
        let id = model.modelId;
        let via = prefix;
        if (prefix && !callable.has(prefix)) continue;
        if (!prefix && PROFILE_ONLY.some((pattern) => pattern.test(id))) {
            via = geography[0] ?? "global";
            id = `${via}.${id}`;
        }
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ id, baseId: baseModelId(model.modelId), name: labelled(model.name, via), via });
    }
    return out;
}
