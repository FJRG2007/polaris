/**
 * What a device on the network probably is, from the little a router can see of
 * it. Pure; never a certainty, so every answer says how it was reached.
 *
 * Three hints, strongest first: the DHCP vendor class the device announces
 * (`MSFT 5.0` is Windows, `android-dhcp-13` is Android), the host name it chose
 * (`iPhone-de-Ana`, `DESKTOP-4F2K9QD`, `EPSON-1A2B3C`) and the maker of its
 * network card. A maker only names a kind when the maker makes little else (a
 * printer company, a console company); Apple, Samsung or Intel say nothing about
 * whether the thing is a phone or a laptop, so they give an operating system or
 * nothing. A device behind a random address with no name is `unknown`: that is
 * what it is.
 *
 * The operating-system names are the ones the sessions screen already draws a mark
 * for (`SystemMark`), so a device and a sign-in look alike.
 */

export type DeviceKind =
    | "computer"
    | "phone"
    | "tablet"
    | "tv"
    | "printer"
    | "console"
    | "camera"
    | "speaker"
    | "network"
    | "server"
    | "iot"
    | "unknown";

export type DeviceOs = "Windows" | "macOS" | "iOS" | "Android" | "Linux";

export interface DeviceGuess {
    readonly kind: DeviceKind;
    readonly os: DeviceOs | null;
    /** A product name where the hints give one: `iPhone`, `Raspberry Pi`, `Xbox`. */
    readonly model: string | null;
    /** Which hint decided: shown beside the guess so it is never taken for fact. */
    readonly basis: "class" | "name" | "maker" | "app" | null;
}

export interface DeviceHints {
    readonly vendor: string | null;
    readonly hostName: string;
    /** The DHCP vendor class (option 60), when the router exposes it. */
    readonly classId: string;
}

const NONE: DeviceGuess = { kind: "unknown", os: null, model: null, basis: null };

const guess = (
    kind: DeviceKind,
    basis: DeviceGuess["basis"],
    os: DeviceOs | null = null,
    model: string | null = null
): DeviceGuess => ({ kind, os, model, basis });

/** The vendor class a DHCP client sends, which software chooses and a user rarely edits. */
function fromClass(classId: string): DeviceGuess | null {
    const id = classId.trim();
    if (id === "") return null;
    if (/^(xbox|MSFT.*xbox)/i.test(id)) return guess("console", "class", null, "Xbox");
    if (/^MSFT\b/i.test(id)) return guess("computer", "class", "Windows");
    if (/^android-dhcp/i.test(id)) return guess("phone", "class", "Android");
    if (/^dhcpcd/i.test(id)) return guess("computer", "class", "Linux");
    if (/^udhcp/i.test(id)) return guess("iot", "class", "Linux");
    if (/^(roku|amazon-fire|chromecast)/i.test(id)) return guess("tv", "class");
    if (/^(PS4|PS5|playstation)/i.test(id)) return guess("console", "class", null, "PlayStation");
    return null;
}

/** Host-name patterns, most specific first. Matched against the name as it was typed. */
const NAMES: readonly (readonly [RegExp, DeviceGuess])[] = [
    [/iphone/i, guess("phone", "name", "iOS", "iPhone")],
    [/ipad/i, guess("tablet", "name", "iOS", "iPad")],
    [
        /macbook|imac|mac-?mini|mac-?studio|(^|[-_ ])(mbp|mba)\b/i,
        guess("computer", "name", "macOS", "Mac")
    ],
    [/apple-?tv|appletv/i, guess("tv", "name", null, "Apple TV")],
    [/homepod/i, guess("speaker", "name", null, "HomePod")],
    [/^(desktop|laptop|win|pc)-[a-z0-9]{5,}/i, guess("computer", "name", "Windows")],
    [/galaxy-?tab/i, guess("tablet", "name", "Android", "Galaxy Tab")],
    [
        /galaxy|pixel|redmi|oneplus|oppo|realme|poco|huawei-?p|android/i,
        guess("phone", "name", "Android")
    ],
    [/playstation|^ps[45]\b|^ps[45]-/i, guess("console", "name", null, "PlayStation")],
    [/xbox/i, guess("console", "name", null, "Xbox")],
    [/nintendo|^switch\b/i, guess("console", "name", null, "Nintendo")],
    [/steam-?deck/i, guess("console", "name", "Linux", "Steam Deck")],
    [/chromecast|google-?home|nest-?(mini|hub|audio)|echo|alexa|sonos/i, guess("speaker", "name")],
    [
        /bravia|roku|fire-?tv|firestick|webos|smart-?tv|^tv\b|-tv$|samsung-?tv|tizen/i,
        guess("tv", "name")
    ],
    [
        /printer|laserjet|officejet|deskjet|epson|brother|canon|^hp[0-9a-f]{6}|^npi[0-9a-f]{6}/i,
        guess("printer", "name")
    ],
    [/cam(era)?\b|ipcam|reolink|hikvision|dahua|amcrest|doorbell|^ring-/i, guess("camera", "name")],
    [/raspberr|^rpi/i, guess("server", "name", "Linux", "Raspberry Pi")],
    [/^nas\b|[-_ ]nas\b|synology|diskstation|qnap|unraid|truenas/i, guess("server", "name")],
    [
        /^esp(8266|32|[-_]?[0-9a-f]{4,})|tasmota|shelly|wled|homeassistant|^wiz|tuya|sonoff|zigbee/i,
        guess("iot", "name")
    ],
    [/ubuntu|debian|fedora|archlinux|linux/i, guess("computer", "name", "Linux")]
];

/**
 * Names that only mean something with the maker's: `C200_4272D3` is a Tapo camera
 * on a TP-Link card and could be anything on another. Maker, host name, answer.
 */
const MAKER_NAMES: readonly (readonly [RegExp, RegExp, DeviceGuess])[] = [
    [/^tp-?link/i, /^(c[1-7]\d{2}(ws)?[-_]|tapo[-_])/i, guess("camera", "name")]
];

/** Makers that make one kind of thing, matched against the registry's short name. */
const MAKERS: readonly (readonly [RegExp, DeviceGuess])[] = [
    [
        /^(brother|canon|epson|lexmark|xerox|ricoh|kyocera|konica|oki |zebra|sharp printer)/i,
        guess("printer", "maker")
    ],
    [/^sony interactive/i, guess("console", "maker", null, "PlayStation")],
    [/^nintendo/i, guess("console", "maker", null, "Nintendo")],
    [/^(roku|vizio|tcl|hisense)/i, guess("tv", "maker")],
    [/^(sonos|bose)/i, guess("speaker", "maker")],
    [/^(hikvision|dahua|reolink|axis comm|amcrest|wyze|arlo|eufy)/i, guess("camera", "maker")],
    [
        /^(espressif|tuya|shelly|allterco|sonoff|itead|ihome|lifx|philips lighting|signify|ecobee|tp-?link smart|ring)/i,
        guess("iot", "maker")
    ],
    [/^raspberry pi/i, guess("server", "maker", "Linux", "Raspberry Pi")],
    [/^(synology|qnap|western digital|asustor)/i, guess("server", "maker")],
    [
        /^(ubiquiti|mikrotik|netgear|tp-?link|cisco|zyxel|d-link|aruba|ruckus|juniper|fortinet|avm|draytek|engenius)/i,
        guess("network", "maker")
    ],
    [/^(dell|lenovo|asus|acer|msi|gigabyte|intel|framework)/i, guess("computer", "maker")],
    [/^apple/i, guess("unknown", "maker", null, "Apple")]
];

export function guessDevice(hints: DeviceHints): DeviceGuess {
    const fromDhcp = fromClass(hints.classId);
    const name = hints.hostName.trim();
    const named =
        name === ""
            ? null
            : (MAKER_NAMES.find(
                  ([maker, pattern]) => maker.test(hints.vendor ?? "") && pattern.test(name)
              )?.[2] ??
              NAMES.find(([pattern]) => pattern.test(name))?.[1] ??
              null);
    if (fromDhcp && named) {
        // The class says which system; a console or a printer's own name says what it is.
        const personal = ["computer", "phone", "tablet"].includes(named.kind);
        return { ...named, os: named.os ?? (personal ? fromDhcp.os : null) };
    }
    if (fromDhcp) return fromDhcp;
    if (named) return named;
    const maker = hints.vendor
        ? (MAKERS.find(([pattern]) => pattern.test(hints.vendor!))?.[1] ?? null)
        : null;
    return maker ?? NONE;
}
