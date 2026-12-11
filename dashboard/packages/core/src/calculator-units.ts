/**
 * The units Polaris search's calculator reads ("5 km in mi", "1 m + 20 cm",
 * "100 f to c"): each one as a factor (and, for temperature, an offset) of its
 * family's base unit. A fixed table, so a word nobody listed stays a word.
 *
 * Only the symbols are here ("km", "°C"), which read the same in every
 * language; the words ("kilometers", "kilómetros") are each language's, in
 * `messages/<locale>/calculator.json`, and come in as a `UnitWords` map.
 */

export type UnitFamily = "length" | "mass" | "volume" | "temperature" | "data" | "speed" | "area" | "time";

export interface UnitDefinition {
    /** The symbol it is shown and copied with: "km", "°C", "m²". */
    readonly id: string;
    readonly family: UnitFamily;
    /** base = value * factor + offset. */
    readonly factor: number;
    readonly offset?: number;
    /** The sanctioned `Intl.NumberFormat` unit, when there is one, so the answer
     *  reads in the reader's language ("26 días"). */
    readonly intl?: string;
    /** Whether `Intl` writes it out long ("3 days") rather than short ("3 km"). */
    readonly long?: boolean;
}

const DAY = 86_400;

const DEFINITIONS: readonly (UnitDefinition & { readonly symbols: readonly string[] })[] = [
    // Length, in meters.
    { id: "nm", family: "length", factor: 1e-9, symbols: ["nm"] },
    { id: "µm", family: "length", factor: 1e-6, symbols: ["µm", "um"] },
    { id: "mm", family: "length", factor: 0.001, intl: "millimeter", symbols: ["mm"] },
    { id: "cm", family: "length", factor: 0.01, intl: "centimeter", symbols: ["cm"] },
    { id: "m", family: "length", factor: 1, intl: "meter", symbols: ["m"] },
    { id: "km", family: "length", factor: 1000, intl: "kilometer", symbols: ["km"] },
    { id: "in", family: "length", factor: 0.0254, intl: "inch", symbols: ["in"] },
    { id: "ft", family: "length", factor: 0.3048, intl: "foot", symbols: ["ft"] },
    { id: "yd", family: "length", factor: 0.9144, intl: "yard", symbols: ["yd"] },
    { id: "mi", family: "length", factor: 1609.344, intl: "mile", symbols: ["mi"] },
    { id: "nmi", family: "length", factor: 1852, symbols: ["nmi"] },
    // Mass, in grams.
    { id: "mg", family: "mass", factor: 0.001, intl: "milligram", symbols: ["mg"] },
    { id: "g", family: "mass", factor: 1, intl: "gram", symbols: ["g"] },
    { id: "kg", family: "mass", factor: 1000, intl: "kilogram", symbols: ["kg", "kgs"] },
    { id: "t", family: "mass", factor: 1e6, symbols: ["t"] },
    { id: "oz", family: "mass", factor: 28.349523125, intl: "ounce", symbols: ["oz"] },
    { id: "lb", family: "mass", factor: 453.59237, intl: "pound", symbols: ["lb", "lbs"] },
    { id: "st", family: "mass", factor: 6350.29318, intl: "stone", symbols: ["st"] },
    // Volume, in liters.
    { id: "ml", family: "volume", factor: 0.001, intl: "milliliter", symbols: ["ml"] },
    { id: "cl", family: "volume", factor: 0.01, symbols: ["cl"] },
    { id: "dl", family: "volume", factor: 0.1, symbols: ["dl"] },
    { id: "l", family: "volume", factor: 1, intl: "liter", symbols: ["l"] },
    { id: "m³", family: "volume", factor: 1000, symbols: ["m3", "m³"] },
    { id: "cm³", family: "volume", factor: 0.001, symbols: ["cm3", "cm³", "cc"] },
    { id: "gal", family: "volume", factor: 3.785411784, intl: "gallon", symbols: ["gal"] },
    { id: "qt", family: "volume", factor: 0.946352946, symbols: ["qt"] },
    { id: "pt", family: "volume", factor: 0.473176473, symbols: ["pt"] },
    { id: "cup", family: "volume", factor: 0.2365882365, symbols: [] },
    { id: "fl oz", family: "volume", factor: 0.0295735295625, intl: "fluid-ounce", symbols: ["floz", "fl oz"] },
    { id: "tbsp", family: "volume", factor: 0.01478676478125, symbols: ["tbsp"] },
    { id: "tsp", family: "volume", factor: 0.00492892159375, symbols: ["tsp"] },
    // Temperature, in degrees Celsius.
    { id: "°C", family: "temperature", factor: 1, intl: "celsius", symbols: ["c", "°c", "ºc"] },
    { id: "°F", family: "temperature", factor: 5 / 9, offset: -160 / 9, intl: "fahrenheit", symbols: ["f", "°f", "ºf"] },
    { id: "K", family: "temperature", factor: 1, offset: -273.15, symbols: ["k"] },
    // Data, in bytes.
    { id: "bit", family: "data", factor: 1 / 8, intl: "bit", symbols: [] },
    { id: "kbit", family: "data", factor: 125, intl: "kilobit", symbols: ["kbit", "kbits"] },
    { id: "Mbit", family: "data", factor: 125e3, intl: "megabit", symbols: ["mbit", "mbits"] },
    { id: "Gbit", family: "data", factor: 125e6, intl: "gigabit", symbols: ["gbit", "gbits"] },
    { id: "B", family: "data", factor: 1, intl: "byte", symbols: ["b"] },
    { id: "kB", family: "data", factor: 1e3, intl: "kilobyte", symbols: ["kb"] },
    { id: "MB", family: "data", factor: 1e6, intl: "megabyte", symbols: ["mb"] },
    { id: "GB", family: "data", factor: 1e9, intl: "gigabyte", symbols: ["gb"] },
    { id: "TB", family: "data", factor: 1e12, intl: "terabyte", symbols: ["tb"] },
    { id: "PB", family: "data", factor: 1e15, intl: "petabyte", symbols: ["pb"] },
    { id: "KiB", family: "data", factor: 1024, symbols: ["kib"] },
    { id: "MiB", family: "data", factor: 1024 ** 2, symbols: ["mib"] },
    { id: "GiB", family: "data", factor: 1024 ** 3, symbols: ["gib"] },
    { id: "TiB", family: "data", factor: 1024 ** 4, symbols: ["tib"] },
    // Speed, in meters per second.
    { id: "m/s", family: "speed", factor: 1, intl: "meter-per-second", symbols: ["m/s", "mps"] },
    { id: "km/h", family: "speed", factor: 1000 / 3600, intl: "kilometer-per-hour", symbols: ["km/h", "kmh", "kph", "kmph"] },
    { id: "mph", family: "speed", factor: 0.44704, intl: "mile-per-hour", symbols: ["mph", "mi/h"] },
    { id: "ft/s", family: "speed", factor: 0.3048, symbols: ["ft/s", "fps"] },
    { id: "kn", family: "speed", factor: 1852 / 3600, symbols: ["kn", "kt"] },
    // Area, in square meters.
    { id: "mm²", family: "area", factor: 1e-6, symbols: ["mm2", "mm²"] },
    { id: "cm²", family: "area", factor: 1e-4, symbols: ["cm2", "cm²"] },
    { id: "m²", family: "area", factor: 1, symbols: ["m2", "m²", "sqm"] },
    { id: "km²", family: "area", factor: 1e6, symbols: ["km2", "km²"] },
    { id: "in²", family: "area", factor: 0.00064516, symbols: ["in2", "in²"] },
    { id: "ft²", family: "area", factor: 0.09290304, symbols: ["ft2", "ft²", "sqft"] },
    { id: "yd²", family: "area", factor: 0.83612736, symbols: ["yd2", "yd²"] },
    { id: "mi²", family: "area", factor: 2589988.110336, symbols: ["mi2", "mi²"] },
    { id: "ha", family: "area", factor: 1e4, intl: "hectare", symbols: ["ha"] },
    { id: "ac", family: "area", factor: 4046.8564224, intl: "acre", symbols: ["ac"] },
    // Time, in seconds.
    { id: "ms", family: "time", factor: 0.001, intl: "millisecond", symbols: ["ms"] },
    { id: "s", family: "time", factor: 1, intl: "second", long: true, symbols: ["s", "sec", "secs"] },
    { id: "min", family: "time", factor: 60, intl: "minute", long: true, symbols: ["min", "mins"] },
    { id: "h", family: "time", factor: 3600, intl: "hour", long: true, symbols: ["h", "hr", "hrs"] },
    { id: "d", family: "time", factor: DAY, intl: "day", long: true, symbols: ["d"] },
    { id: "wk", family: "time", factor: 7 * DAY, intl: "week", long: true, symbols: ["wk", "wks"] },
    { id: "fortnight", family: "time", factor: 14 * DAY, symbols: [] },
    // A month and a year on average, as a conversion has to take one.
    { id: "mo", family: "time", factor: 30.436875 * DAY, intl: "month", long: true, symbols: ["mo"] },
    { id: "yr", family: "time", factor: 365.2425 * DAY, intl: "year", long: true, symbols: ["yr", "yrs"] }
];

const BY_SYMBOL: ReadonlyMap<string, UnitDefinition> = new Map(
    DEFINITIONS.flatMap(({ symbols, ...unit }) => symbols.map((symbol) => [symbol, unit] as const))
);
const BY_ID: ReadonlyMap<string, UnitDefinition> = new Map(DEFINITIONS.map(({ symbols: _, ...unit }) => [unit.id, unit]));

/** Unit words in the reader's languages: the unit id ("km") by the word ("kilómetros"). */
export type UnitWords = ReadonlyMap<string, string>;

/** The unit a symbol or word names ("km", "Kilometres", "°C"), or undefined. */
export function unitNamed(name: string, words?: UnitWords): UnitDefinition | undefined {
    const key = name.toLowerCase();
    const id = words?.get(key);
    return BY_SYMBOL.get(key) ?? (id === undefined ? undefined : BY_ID.get(id));
}

/** The unit a symbol ("km/h") stands for, as `Calculation.unit` carries it. */
export function unitById(id: string): UnitDefinition | undefined {
    return BY_ID.get(id);
}

/** Every unit id, for checking that a language's words name units that exist. */
export const UNIT_IDS: readonly string[] = DEFINITIONS.map((unit) => unit.id);

/** The longest run of words, from `words[at]`, that names a unit, and how many
 *  words it took: "fl oz", "nautical miles", "km". */
export function unitAt(words: readonly string[], at: number, names?: UnitWords): { unit: UnitDefinition; length: number } | null {
    for (const length of [3, 2, 1]) {
        if (at + length > words.length) continue;
        const unit = unitNamed(words.slice(at, at + length).join(" "), names);
        if (unit) return { unit, length };
    }
    return null;
}

/** `value` in `from`, written in `to` (one family). */
export function convertUnit(value: number, from: UnitDefinition, to: UnitDefinition): number {
    const base = value * from.factor + (from.offset ?? 0);
    return (base - (to.offset ?? 0)) / to.factor;
}
