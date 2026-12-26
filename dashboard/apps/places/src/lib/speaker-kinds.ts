/**
 * A speaker as a device: a profile document (`profile-kinds`), so its volume,
 * mute, input and sound mode are drawn and automated by what already draws a
 * profiled appliance.
 *
 * The input and sound-mode numbers are python-temescal's, with the higher
 * sound modes read off newer units by spydey74/ha-lg-soundbar.
 *
 * Pure and client-safe.
 */

import {
    POWER_OFF,
    POWER_ON,
    PROFILE_LIMITS,
    type ProfileProperty,
    type ProfileView
} from "./profile-kinds";

export const LG_SPEAKER_INPUTS: Readonly<Record<number, string>> = {
    0: "INPUT_WIFI",
    1: "INPUT_BLUETOOTH",
    2: "INPUT_PORTABLE",
    3: "INPUT_AUX",
    4: "INPUT_OPTICAL",
    5: "INPUT_CP",
    6: "INPUT_HDMI",
    7: "INPUT_ARC",
    8: "INPUT_SPOTIFY",
    9: "INPUT_OPTICAL_2",
    10: "INPUT_HDMI_2",
    11: "INPUT_HDMI_3",
    12: "INPUT_LG_TV",
    13: "INPUT_MIC",
    14: "INPUT_CHROMECAST",
    15: "INPUT_OPTICAL_ARC",
    16: "INPUT_LG_OPTICAL",
    17: "INPUT_FM",
    18: "INPUT_USB",
    19: "INPUT_USB_2"
};

export const LG_SPEAKER_MODES: Readonly<Record<number, string>> = {
    0: "MODE_STANDARD",
    1: "MODE_BASS",
    2: "MODE_FLAT",
    3: "MODE_BOOST",
    4: "MODE_TREBLE_BASS",
    5: "MODE_USER",
    6: "MODE_MUSIC",
    7: "MODE_CINEMA",
    8: "MODE_NIGHT",
    9: "MODE_NEWS",
    10: "MODE_VOICE",
    11: "MODE_IA_SOUND",
    12: "MODE_ADAPTIVE",
    13: "MODE_MOVIE",
    14: "MODE_BASS_BLAST",
    15: "MODE_DOLBY_ATMOS",
    16: "MODE_DTS_VIRTUAL_X",
    17: "MODE_BASS_BOOST_PLUS",
    18: "MODE_DTS_X",
    19: "MODE_AI_SOUND_PRO",
    21: "MODE_SPORTS",
    22: "MODE_GAME",
    26: "MODE_CLEAR_VOICE_PRO"
};

export interface SpeakerReading {
    /** Null where the speaker does not report power, so none is offered. */
    readonly power: boolean | null;
    readonly volume: { readonly level: number; readonly max: number } | null;
    readonly muted: boolean | null;
    readonly input: number | null;
    readonly inputs: readonly number[];
    readonly mode: number | null;
    readonly modes: readonly number[];
    /** Whether something is loaded that can be played and paused. */
    readonly playback: boolean;
}

function property(
    id: string,
    type: ProfileProperty["type"],
    rest: Partial<ProfileProperty>
): ProfileProperty {
    return {
        id,
        sub: null,
        resource: "speaker",
        key: id,
        location: null,
        located: false,
        type,
        readable: true,
        writable: true,
        choices: [],
        range: null,
        unit: null,
        value: null,
        ...rest
    };
}

/** A pick among the numbers the speaker offers, the current one kept among
 *  them; nothing where it offers none. */
function pick(
    id: string,
    names: Readonly<Record<number, string>>,
    unnamed: string,
    current: number | null,
    offered: readonly number[]
): ProfileProperty[] {
    const word = (index: number): string => names[index] ?? `${unnamed}_${index}`;
    const all = new Set(offered);
    if (all.size === 0) return [];
    if (current !== null) all.add(current);
    return [
        property(id, "enum", {
            choices: [...all].slice(0, PROFILE_LIMITS.choices).map(word),
            value: current === null ? null : word(current)
        })
    ];
}

export function speakerProfile(reading: SpeakerReading): ProfileView {
    const max = Math.max(1, reading.volume?.max ?? 1);
    const inputs = pick("source", LG_SPEAKER_INPUTS, "INPUT", reading.input, reading.inputs);
    return {
        type: "SPEAKER",
        power: reading.power === null ? null : "power",
        // What the badge reads on a unit that does not say whether it is on.
        headline: reading.power === null && inputs[0]?.value ? "source" : null,
        properties: [
            ...(reading.power === null
                ? []
                : [
                      property("power", "enum", {
                          choices: [POWER_ON, POWER_OFF],
                          value: reading.power ? POWER_ON : POWER_OFF
                      })
                  ]),
            ...(reading.volume
                ? [
                      property("volume", "range", {
                          range: { min: 0, max, step: 1 },
                          value: Math.min(max, Math.max(0, Math.round(reading.volume.level)))
                      })
                  ]
                : []),
            ...(reading.muted === null
                ? []
                : [property("muted", "boolean", { value: reading.muted })]),
            ...inputs,
            ...pick("sound_mode", LG_SPEAKER_MODES, "MODE", reading.mode, reading.modes),
            ...(reading.playback
                ? [property("playback", "enum", { readable: false, choices: ["PLAY", "PAUSE"] })]
                : [])
        ]
    };
}
