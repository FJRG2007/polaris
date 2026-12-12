/**
 * The makes of network equipment the Router app can add, one row each.
 *
 * Only a make with a working driver behind it is listed: a row here is a
 * promise that adding one reads its state and applies networks to it. The add
 * dialog, its search, the defaults it fills in and the port it tries are all
 * read from this list, so a new make is a driver plus one row, and no screen
 * names a brand. Client-safe and pure.
 */

import type { EquipmentKind, Scheme } from "./schema";

/** What a piece of equipment is to the network, which decides its icon and copy. */
export type EquipmentRole = "router" | "controller";

export interface EquipmentProvider {
    /** The driver that talks to it. */
    readonly kind: EquipmentKind;
    /** The maker and the product line, as they write them: never translated. */
    readonly brand: string;
    readonly product: string;
    readonly role: EquipmentRole;
    /** The maker's own mark under /public/logos, drawn on a white tile. */
    readonly logo: string;
    /** The name a new one is given until somebody types another. */
    readonly suggestedName: string;
    /** The account its own setup creates, where it has one. */
    readonly suggestedUsername: string;
    /** Whether it groups devices into sites, one of which is the one read. */
    readonly sites: boolean;
    /** The port each scheme answers on when none is given. */
    readonly ports: Readonly<Record<Scheme, number>>;
    /** Words somebody may search by that are in neither name: models, older names. */
    readonly keywords: readonly string[];
}

export const EQUIPMENT_PROVIDERS: readonly EquipmentProvider[] = [
    {
        kind: "routeros",
        brand: "MikroTik", // i18n-ignore
        product: "RouterOS", // i18n-ignore
        role: "router",
        logo: "/logos/network/mikrotik.svg",
        suggestedName: "MikroTik", // i18n-ignore
        suggestedUsername: "admin", // i18n-ignore
        sites: false,
        ports: { https: 443, http: 80 },
        keywords: ["routerboard", "hap", "hex", "ccr", "crs", "rb5009", "chr", "router"]
    },
    {
        kind: "unifi",
        brand: "Ubiquiti", // i18n-ignore
        product: "UniFi", // i18n-ignore
        role: "controller",
        logo: "/logos/storage/ubiquiti.svg",
        suggestedName: "UniFi", // i18n-ignore
        suggestedUsername: "",
        sites: true,
        ports: { https: 8443, http: 8080 },
        keywords: [
            "cloud key",
            "dream machine",
            "udm",
            "network application",
            "access point",
            "wifi",
            "controller"
        ]
    }
];

/** The row for a driver. Every kind has one (asserted in the registry test). */
export function providerOf(kind: EquipmentKind): EquipmentProvider {
    return EQUIPMENT_PROVIDERS.find((one) => one.kind === kind) ?? EQUIPMENT_PROVIDERS[0]!;
}
