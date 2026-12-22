/**
 * What the list says about a TV it does not name: the same model in another size,
 * or at least its brand. And the answer for a TV Polaris already controls, whose
 * connection says which system it runs without anyone opening its About screen.
 */

import { compactModel } from "./search.js";
import { tierFor, type TvRuling } from "./rules.js";
import type { TvModel, TvPlatform } from "./schema.js";

/** A TV somebody already connected to Polaris. */
export interface OwnTv {
    readonly id: string;
    readonly name: string;
    /** As the TV reports it; null when it did not. */
    readonly model: string | null;
    /** The system its connection proves; null when the connection says nothing. */
    readonly platform: TvPlatform | null;
    /** Where it is, as its app calls the place. */
    readonly place: string | null;
    /** Its address on the network, only for somebody who may see it. */
    readonly address: string | null;
    /** The app that has it, and its page there. */
    readonly app: string;
    readonly href: string;
}

export interface OwnTvAnswer extends TvRuling {
    readonly platform: TvPlatform;
}

export interface NearestTvs {
    /** `series`: the same model in another size. `brand`: other TVs of the brand. */
    readonly by: "series" | "brand";
    /** The series or the brand, as shown. */
    readonly name: string;
    readonly models: readonly TvModel[];
}

/** The model numbers in a text: words with letters and digits, compacted. */
function modelNumbers(text: string): string[] {
    return text
        .split(/[\s,;()/"]+/)
        .map(compactModel)
        .filter((word) => word.length >= 4 && /[a-z]/.test(word) && /\d/.test(word));
}

/** A model number without its size: "98rm7l" and "85rm7l" are "rm7l", "kd55xh90" is "xh90". */
function seriesOf(number: string): string | null {
    const series = number.replace(/^[a-z]{0,3}\d{2,3}(?=[a-z])/, "");
    return series !== number && series.length >= 3 && /\d/.test(series) ? series : null;
}

/** The brand a text names, when the list has it. */
function brandIn(models: readonly TvModel[], text: string): string | null {
    const words = ` ${text.toLowerCase().split(/\s+/).join(" ")} `;
    return models.find((one) => words.includes(` ${one.brand.toLowerCase()} `))?.brand ?? null;
}

const numbersOf = (model: TvModel) => [model.model, ...model.aliases].flatMap(modelNumbers);

/** The models with one of these numbers; none when they are of several brands and none was named. */
function sharing(
    models: readonly TvModel[],
    brand: string | null,
    wanted: readonly string[],
    read: (number: string) => string | null
): TvModel[] {
    if (wanted.length === 0) return [];
    const found = models.filter(
        (model) =>
            (brand === null || model.brand === brand) &&
            numbersOf(model).some((number) => wanted.includes(read(number) ?? ""))
    );
    return new Set(found.map((model) => model.brand)).size === 1 ? found : [];
}

function sameSeries(models: readonly TvModel[], text: string): NearestTvs | null {
    const series = modelNumbers(text).flatMap((number) => seriesOf(number) ?? []);
    const found = sharing(models, brandIn(models, text), series, seriesOf);
    return found.length > 0
        ? { by: "series", name: series.join(" ").toUpperCase(), models: found }
        : null;
}

/** What to show for a search that found nothing; null when nothing on the list is near it. */
export function nearestTvs(models: readonly TvModel[], query: string): NearestTvs | null {
    const series = sameSeries(models, query);
    if (series) return series;
    const brand = brandIn(models, query);
    return brand
        ? { by: "brand", name: brand, models: models.filter((model) => model.brand === brand) }
        : null;
}

/** Android TV and Google TV answer the same remote, so a connection cannot tell them apart. */
const family = (platform: TvPlatform) => (platform === "google-tv" ? "android-tv" : platform);

/**
 * What a connected TV can take. Its connection decides the system and the list only
 * refines it; without either there is no answer, and null says so.
 */
export function ownTvAnswer(
    models: readonly TvModel[],
    tv: Pick<OwnTv, "name" | "model" | "platform">
): OwnTvAnswer | null {
    const fits = (model: TvModel) =>
        tv.platform === null || family(model.platform) === family(tv.platform);
    const model = tv.model ?? "";
    const brand = brandIn(models, `${tv.name} ${model}`);
    const exact = sharing(models, brand, modelNumbers(model), (number) => number).find(fits);
    if (exact) return { tier: exact.tier, platform: exact.platform, quirks: exact.quirks };
    const near = sameSeries(models, brand ? `${brand} ${model}` : model)?.models.find(fits);
    const platform = near?.platform ?? tv.platform;
    if (platform === null) return null;
    const ruling = tierFor(platform);
    return { ...ruling, platform, quirks: near?.quirks ?? ruling.quirks };
}
