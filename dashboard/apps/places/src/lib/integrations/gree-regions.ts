/** The regions an account lives in: its API server and its MQTT broker. */
export const GREE_REGIONS = {
    europe: { label: "Europe", api: "eugrih", broker: "mqtt-eu" },
    "north-america": { label: "North America", api: "nagrih", broker: "mqtt-na" },
    "latin-america": { label: "Latin America", api: "lagrih", broker: "mqtt-la" },
    "south-america": { label: "South America", api: "sagrih", broker: "mqtt-sa" },
    "middle-east": { label: "Middle East", api: "megrih", broker: "mqtt-me" },
    india: { label: "India", api: "ingrih", broker: "mqtt-in" },
    "east-south-asia": { label: "East South Asia", api: "hkgrih", broker: "mqtt-as" },
    australia: { label: "Australia", api: "augrih", broker: "mqtt-au" },
    china: { label: "China Mainland", api: "grih", broker: "mqtt" },
    russia: { label: "Russia", api: "rugrih", broker: "mqtt-ru" }
} as const;

export type GreeRegion = keyof typeof GREE_REGIONS;
