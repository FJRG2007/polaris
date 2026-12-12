/**
 * LG soundbars and Wi-Fi speakers - Sound Suite included - on the same
 * network, as devices: power, volume, mute, input and sound mode.
 *
 * Local only, with no LG account: LG's ThinQ API lists no audio devices, and
 * the units answer on the network themselves (`lg-speaker-protocol.ts` has
 * the protocol, and what about it is not verified). One connection is one
 * unit, found by a look around this server's network or typed by address.
 *
 * Live: while the unit is connected here its one TCP connection is held open
 * (`lg-speaker-link.ts`), and anything it says - its remote turned up, a TV
 * switching it to ARC - is a read now (`listen`), not at the next turn of the
 * timer.
 *
 * Built against the protocol's own framing and a simulated unit in the tests.
 * Nobody has run this against a real Sound Suite yet, and the connection says
 * so where it is picked.
 *
 * Server-only.
 */

import { portOpen } from "../discovery";
import { HomeError } from "../home-error";
import { macsAt } from "../integrations/mac-locate";
import { forbiddenAddress } from "../integrations/lan-address";
import * as protocol from "../integrations/lg-speaker-protocol";
import { subnetTargets, unitAddressOf } from "../integrations/lan-unit";
import { notSpeakingAt, watchSpeaker, withSpeaker } from "../integrations/lg-speaker-link";
import {
    speakerCommandIssue,
    speakerCommandSchema,
    type DeviceAction,
    type DeviceCommand,
    type SpeakerSettings
} from "../device-kinds";
import {
    DriverError,
    type Credentials,
    type DeviceDriver,
    type DeviceSnapshot,
    type DiscoveredUnit
} from "./contract";

export const LG_SPEAKER = "lg-speaker";

/** What a unit is called when it has not said. */
const FALLBACK_NAME = "LG speaker";
/** The id a unit's row is kept under when it never said its own. */
const FALLBACK_ID = "speaker";

/** How a scan looks: how long a closed port is waited on, how many addresses
 *  at once, and how long a unit that opened its port has to answer. */
const SCAN_CONNECT_MS = 700;
const SCAN_CONCURRENCY = 32;
const SCAN_ANSWER_MS = 2500;

async function addressOf(credentials: Credentials): Promise<string> {
    const typed = credentials.host?.trim();
    if (!typed) throw new HomeError("Pick a speaker from the list or type its address");
    return unitAddressOf(typed);
}

// --- translation --------------------------------------------------------------------

/** What the unit said, in the words a speaker's row is drawn in. */
export function speakerView(state: protocol.SpeakerState): SpeakerSettings {
    const input = state.input === null ? null : protocol.inputWord(state.input);
    const sound = state.sound === null ? null : protocol.soundWord(state.sound);
    const inputs = (state.inputs ?? []).map(protocol.inputWord);
    const sounds = (state.sounds ?? []).map(protocol.soundWord);
    const min = state.volumeMin ?? 0;
    const max = state.volumeMax ?? 0;
    const inRange =
        state.volume !== null && max > min && state.volume >= min && state.volume <= max;
    return {
        volume: inRange ? state.volume : null,
        min: max > min ? min : 0,
        max: max > min ? max : 0,
        muted: state.muted,
        input,
        // A unit that names its input but not the list it is from still has
        // that one: it is offered rather than left as a dead picker.
        inputs: [...new Set(input && inputs.length === 0 ? [input] : inputs)],
        sound,
        sounds: [...new Set(sound && sounds.length === 0 ? [sound] : sounds)]
    };
}

export function speakerSnapshot(state: protocol.SpeakerState, externalId: string): DeviceSnapshot {
    return {
        externalId,
        kind: "speaker",
        name: (state.name ?? FALLBACK_NAME).slice(0, 120),
        model: null,
        firmware: null,
        // A unit that never says whether it is on is taken to be on, as other
        // software that drives these does: it answered, so it is awake.
        state: state.power === false ? "off" : "on",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true,
        speaker: speakerView(state)
    };
}

/** The frame that does what was asked, checked against what the unit just
 *  said it has; and the message whose answer confirms it. */
export function speakerRequest(
    state: protocol.SpeakerState,
    action: DeviceAction,
    command: DeviceCommand | undefined
): protocol.LgRequest {
    if (action === "turn-on") return protocol.powerRequest(true);
    if (action === "turn-off") return protocol.powerRequest(false);
    const parsed = speakerCommandSchema.safeParse(command);
    if (!parsed.success || parsed.data.action !== action)
        throw new DriverError("A speaker cannot do that.", "refused");
    const setting = parsed.data;
    const issue = speakerCommandIssue(speakerView(state), setting);
    if (issue) throw new DriverError(issue, "refused");
    switch (setting.action) {
        case "set-volume":
            return protocol.volumeRequest(setting.volume);
        case "set-mute":
            return protocol.muteRequest(setting.on);
        case "set-input": {
            const index = protocol.inputIndex(setting.input);
            if (index === null) throw new DriverError("A speaker cannot do that.", "refused");
            return protocol.inputRequest(index);
        }
        case "set-sound": {
            const index = protocol.soundIndex(setting.sound);
            if (index === null) throw new DriverError("A speaker cannot do that.", "refused");
            return protocol.soundRequest(index);
        }
    }
}

/** The whole picture of the unit, asked for now. */
async function readUnit(address: string): Promise<protocol.SpeakerState> {
    return withSpeaker(address, async (link) => {
        await link.ask(protocol.STATE_REQUESTS);
        return link.state();
    });
}

// --- finding units --------------------------------------------------------------------

/** Every address on this network with the protocol's port open, a few at a
 *  time. */
async function openPorts(targets: readonly string[]): Promise<string[]> {
    const open: string[] = [];
    let next = 0;
    const worker = async () => {
        while (next < targets.length) {
            const address = targets[next++]!;
            if (forbiddenAddress(address)) continue;
            if (await portOpen(address, protocol.LG_SPEAKER_PORT, SCAN_CONNECT_MS))
                open.push(address);
        }
    };
    await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, targets.length) }, worker));
    return open.sort();
}

/** One address with the port open, asked what it is. */
async function probe(address: string): Promise<DiscoveredUnit> {
    try {
        const state = await withSpeaker(address, async (link) => {
            await link.ask(protocol.STATE_REQUESTS, SCAN_ANSWER_MS);
            return link.state();
        });
        return { name: (state.name ?? "").slice(0, 120), model: "", mac: null, address };
    } catch {
        return { name: "", model: "", mac: null, address, silent: true };
    }
}

async function discoverUnits(): Promise<DiscoveredUnit[]> {
    const open = await openPorts(await subnetTargets());
    const found = await Promise.all(open.map(probe));
    const macs = await macsAt(found.map((unit) => unit.address)).catch(
        () => new Map<string, string>()
    );
    return found.map((unit) => ({ ...unit, mac: macs.get(unit.address) ?? null }));
}

// --- the driver -------------------------------------------------------------------------

export const lgSpeakerDriver: DeviceDriver = {
    connection: LG_SPEAKER,

    /** The units on this network: the port open, then each asked what it is.
     *  One that opens the port and says nothing is listed as such. */
    discover: discoverUnits,

    /** Where a unit is, by its MAC, from a fresh look around. */
    async locate(mac) {
        const wanted = mac.toUpperCase();
        const units = await discoverUnits();
        return units.find((unit) => !unit.silent && unit.mac === wanted)?.address ?? null;
    },

    /** That the unit answers as one of these, and what its own id is, kept so
     *  its row stays the same row whatever address it is at next. */
    async verify(credentials) {
        const address = await addressOf(credentials);
        let state: protocol.SpeakerState;
        try {
            state = await readUnit(address);
        } catch (caught) {
            if (caught instanceof DriverError) throw caught;
            throw notSpeakingAt(address);
        }
        return { ...credentials, unit: (state.id ?? "").slice(0, 120) };
    },

    async list(credentials) {
        const state = await readUnit(await addressOf(credentials));
        return [speakerSnapshot(state, credentials.unit?.trim() || FALLBACK_ID)];
    },

    async act(credentials, _device, action, command) {
        const address = await addressOf(credentials);
        await withSpeaker(address, async (link) => {
            // What it has now, so a setting is checked against the unit and
            // not only against what was stored at the last read.
            await link.ask(protocol.STATE_REQUESTS);
            const request = speakerRequest(link.state(), action, command);
            await link.ask([request, protocol.getRequest(request.msg)]);
        });
    },

    async listen(credentials, changed, signal) {
        await watchSpeaker(await addressOf(credentials), () => changed([]), signal);
    }
};
