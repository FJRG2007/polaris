/**
 * The units Polaris search's calculator reads ("5 km in mi", "1 m + 20 cm",
 * "100 f to c"): each one as a factor (and, for temperature, an offset) of its
 * family's base unit. A fixed table, so a word nobody listed stays a word.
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

const DEFINITIONS: readonly (UnitDefinition & { readonly names: readonly string[] })[] = [
    // Length, in meters.
    { id: "nm", family: "length", factor: 1e-9, names: ["nm", "nanometer", "nanometers", "nanometre", "nanometres"] },
    { id: "µm", family: "length", factor: 1e-6, names: ["µm", "um", "micrometer", "micrometers", "micron", "microns"] },
    { id: "mm", family: "length", factor: 0.001, intl: "millimeter", names: ["mm", "millimeter", "millimeters", "millimetre", "millimetres", "milimetro", "milimetros", "milímetro", "milímetros"] },
    { id: "cm", family: "length", factor: 0.01, intl: "centimeter", names: ["cm", "centimeter", "centimeters", "centimetre", "centimetres", "centimetro", "centimetros", "centímetro", "centímetros"] },
    { id: "m", family: "length", factor: 1, intl: "meter", names: ["m", "meter", "meters", "metre", "metres", "metro", "metros"] },
    { id: "km", family: "length", factor: 1000, intl: "kilometer", names: ["km", "kilometer", "kilometers", "kilometre", "kilometres", "kilometro", "kilometros", "kilómetro", "kilómetros"] },
    { id: "in", family: "length", factor: 0.0254, intl: "inch", names: ["in", "inch", "inches", "pulgada", "pulgadas"] },
    { id: "ft", family: "length", factor: 0.3048, intl: "foot", names: ["ft", "foot", "feet", "pie", "pies"] },
    { id: "yd", family: "length", factor: 0.9144, intl: "yard", names: ["yd", "yard", "yards", "yarda", "yardas"] },
    { id: "mi", family: "length", factor: 1609.344, intl: "mile", names: ["mi", "mile", "miles", "milla", "millas"] },
    { id: "nmi", family: "length", factor: 1852, names: ["nmi", "nautical mile", "nautical miles"] },
    // Mass, in grams.
    { id: "mg", family: "mass", factor: 0.001, intl: "milligram", names: ["mg", "milligram", "milligrams", "miligramo", "miligramos"] },
    { id: "g", family: "mass", factor: 1, intl: "gram", names: ["g", "gram", "grams", "gramme", "grammes", "gramo", "gramos"] },
    { id: "kg", family: "mass", factor: 1000, intl: "kilogram", names: ["kg", "kgs", "kilogram", "kilograms", "kilo", "kilos", "kilogramo", "kilogramos"] },
    { id: "t", family: "mass", factor: 1e6, names: ["t", "tonne", "tonnes", "tonelada", "toneladas"] },
    { id: "oz", family: "mass", factor: 28.349523125, intl: "ounce", names: ["oz", "ounce", "ounces", "onza", "onzas"] },
    { id: "lb", family: "mass", factor: 453.59237, intl: "pound", names: ["lb", "lbs", "pound", "pounds", "libra", "libras"] },
    { id: "st", family: "mass", factor: 6350.29318, intl: "stone", names: ["st", "stone", "stones"] },
    // Volume, in liters.
    { id: "ml", family: "volume", factor: 0.001, intl: "milliliter", names: ["ml", "milliliter", "milliliters", "millilitre", "millilitres", "mililitro", "mililitros"] },
    { id: "cl", family: "volume", factor: 0.01, names: ["cl", "centiliter", "centiliters", "centilitre", "centilitres", "centilitro", "centilitros"] },
    { id: "dl", family: "volume", factor: 0.1, names: ["dl", "deciliter", "deciliters", "decilitre", "decilitres", "decilitro", "decilitros"] },
    { id: "l", family: "volume", factor: 1, intl: "liter", names: ["l", "liter", "liters", "litre", "litres", "litro", "litros"] },
    { id: "m³", family: "volume", factor: 1000, names: ["m3", "m³", "cubic meter", "cubic meters", "cubic metre", "cubic metres"] },
    { id: "cm³", family: "volume", factor: 0.001, names: ["cm3", "cm³", "cc"] },
    { id: "gal", family: "volume", factor: 3.785411784, intl: "gallon", names: ["gal", "gallon", "gallons", "galon", "galones", "galón"] },
    { id: "qt", family: "volume", factor: 0.946352946, names: ["qt", "quart", "quarts"] },
    { id: "pt", family: "volume", factor: 0.473176473, names: ["pt", "pint", "pints", "pinta", "pintas"] },
    { id: "cup", family: "volume", factor: 0.2365882365, names: ["cups", "taza", "tazas"] },
    { id: "fl oz", family: "volume", factor: 0.0295735295625, intl: "fluid-ounce", names: ["floz", "fl oz", "fluid ounce", "fluid ounces"] },
    { id: "tbsp", family: "volume", factor: 0.01478676478125, names: ["tbsp", "tablespoon", "tablespoons", "cucharada", "cucharadas"] },
    { id: "tsp", family: "volume", factor: 0.00492892159375, names: ["tsp", "teaspoon", "teaspoons", "cucharadita", "cucharaditas"] },
    // Temperature, in degrees Celsius.
    { id: "°C", family: "temperature", factor: 1, intl: "celsius", names: ["c", "°c", "ºc", "celsius", "centigrade"] },
    { id: "°F", family: "temperature", factor: 5 / 9, offset: -160 / 9, intl: "fahrenheit", names: ["f", "°f", "ºf", "fahrenheit"] },
    { id: "K", family: "temperature", factor: 1, offset: -273.15, names: ["k", "kelvin", "kelvins"] },
    // Data, in bytes.
    { id: "bit", family: "data", factor: 1 / 8, intl: "bit", names: ["bit", "bits"] },
    { id: "kbit", family: "data", factor: 125, intl: "kilobit", names: ["kbit", "kbits", "kilobit", "kilobits"] },
    { id: "Mbit", family: "data", factor: 125e3, intl: "megabit", names: ["mbit", "mbits", "megabit", "megabits"] },
    { id: "Gbit", family: "data", factor: 125e6, intl: "gigabit", names: ["gbit", "gbits", "gigabit", "gigabits"] },
    { id: "B", family: "data", factor: 1, intl: "byte", names: ["b", "byte", "bytes"] },
    { id: "kB", family: "data", factor: 1e3, intl: "kilobyte", names: ["kb", "kilobyte", "kilobytes"] },
    { id: "MB", family: "data", factor: 1e6, intl: "megabyte", names: ["mb", "megabyte", "megabytes"] },
    { id: "GB", family: "data", factor: 1e9, intl: "gigabyte", names: ["gb", "gigabyte", "gigabytes"] },
    { id: "TB", family: "data", factor: 1e12, intl: "terabyte", names: ["tb", "terabyte", "terabytes"] },
    { id: "PB", family: "data", factor: 1e15, intl: "petabyte", names: ["pb", "petabyte", "petabytes"] },
    { id: "KiB", family: "data", factor: 1024, names: ["kib", "kibibyte", "kibibytes"] },
    { id: "MiB", family: "data", factor: 1024 ** 2, names: ["mib", "mebibyte", "mebibytes"] },
    { id: "GiB", family: "data", factor: 1024 ** 3, names: ["gib", "gibibyte", "gibibytes"] },
    { id: "TiB", family: "data", factor: 1024 ** 4, names: ["tib", "tebibyte", "tebibytes"] },
    // Speed, in meters per second.
    { id: "m/s", family: "speed", factor: 1, intl: "meter-per-second", names: ["m/s", "mps"] },
    { id: "km/h", family: "speed", factor: 1000 / 3600, intl: "kilometer-per-hour", names: ["km/h", "kmh", "kph", "kmph"] },
    { id: "mph", family: "speed", factor: 0.44704, intl: "mile-per-hour", names: ["mph", "mi/h"] },
    { id: "ft/s", family: "speed", factor: 0.3048, names: ["ft/s", "fps"] },
    { id: "kn", family: "speed", factor: 1852 / 3600, names: ["kn", "kt", "knot", "knots", "nudo", "nudos"] },
    // Area, in square meters.
    { id: "mm²", family: "area", factor: 1e-6, names: ["mm2", "mm²"] },
    { id: "cm²", family: "area", factor: 1e-4, names: ["cm2", "cm²"] },
    { id: "m²", family: "area", factor: 1, names: ["m2", "m²", "sqm"] },
    { id: "km²", family: "area", factor: 1e6, names: ["km2", "km²"] },
    { id: "in²", family: "area", factor: 0.00064516, names: ["in2", "in²"] },
    { id: "ft²", family: "area", factor: 0.09290304, names: ["ft2", "ft²", "sqft"] },
    { id: "yd²", family: "area", factor: 0.83612736, names: ["yd2", "yd²"] },
    { id: "mi²", family: "area", factor: 2589988.110336, names: ["mi2", "mi²"] },
    { id: "ha", family: "area", factor: 1e4, intl: "hectare", names: ["ha", "hectare", "hectares", "hectarea", "hectareas", "hectárea", "hectáreas"] },
    { id: "ac", family: "area", factor: 4046.8564224, intl: "acre", names: ["ac", "acre", "acres"] },
    // Time, in seconds.
    { id: "ms", family: "time", factor: 0.001, intl: "millisecond", names: ["ms", "millisecond", "milliseconds", "milisegundo", "milisegundos"] },
    { id: "s", family: "time", factor: 1, intl: "second", long: true, names: ["s", "sec", "secs", "second", "seconds", "segundo", "segundos"] },
    { id: "min", family: "time", factor: 60, intl: "minute", long: true, names: ["min", "mins", "minute", "minutes", "minuto", "minutos"] },
    { id: "h", family: "time", factor: 3600, intl: "hour", long: true, names: ["h", "hr", "hrs", "hour", "hours", "hora", "horas"] },
    { id: "d", family: "time", factor: DAY, intl: "day", long: true, names: ["d", "day", "days", "dia", "dias", "día", "días"] },
    { id: "wk", family: "time", factor: 7 * DAY, intl: "week", long: true, names: ["wk", "wks", "week", "weeks", "semana", "semanas"] },
    { id: "fortnight", family: "time", factor: 14 * DAY, names: ["fortnight", "fortnights"] },
    // A month and a year on average, as a conversion has to take one.
    { id: "mo", family: "time", factor: 30.436875 * DAY, intl: "month", long: true, names: ["mo", "month", "months", "mes", "meses"] },
    { id: "yr", family: "time", factor: 365.2425 * DAY, intl: "year", long: true, names: ["yr", "yrs", "year", "years", "año", "años"] }
];

const BY_NAME: ReadonlyMap<string, UnitDefinition> = new Map(
    DEFINITIONS.flatMap(({ names, ...unit }) => names.map((name) => [name, unit] as const))
);
const BY_ID: ReadonlyMap<string, UnitDefinition> = new Map(DEFINITIONS.map(({ names: _, ...unit }) => [unit.id, unit]));

/** The unit a word names ("km", "Kilometres", "°C"), or undefined. */
export function unitNamed(name: string): UnitDefinition | undefined {
    return BY_NAME.get(name.toLowerCase());
}

/** The unit a symbol ("km/h") stands for, as `Calculation.unit` carries it. */
export function unitById(id: string): UnitDefinition | undefined {
    return BY_ID.get(id);
}

/** The longest run of words, from `words[at]`, that names a unit, and how many
 *  words it took: "fl oz", "nautical miles", "km". */
export function unitAt(words: readonly string[], at: number): { unit: UnitDefinition; length: number } | null {
    for (const length of [3, 2, 1]) {
        if (at + length > words.length) continue;
        const unit = unitNamed(words.slice(at, at + length).join(" "));
        if (unit) return { unit, length };
    }
    return null;
}

/** `value` in `from`, written in `to` (one family). */
export function convertUnit(value: number, from: UnitDefinition, to: UnitDefinition): number {
    const base = value * from.factor + (from.offset ?? 0);
    return (base - (to.offset ?? 0)) / to.factor;
}
