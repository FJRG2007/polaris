/**
 * LG speakers and soundbars on the same network, as devices.
 *
 * One connection is one speaker. Where it answers LG's local protocol
 * (`integrations/lg-speaker`) it gives volume, mute, input, sound mode and,
 * on the units that report it, power. Where it does not but is a Google Cast
 * receiver, the dashboard's Cast sender (`host.tvControl`) gives volume, mute
 * and play or pause.
 *
 * LG's ThinQ Connect API lists no audio product, so this is the only way in.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import type { DeviceAction } from "../device-kinds";
import { POWER_OFF, POWER_ON, profileCommandSchema } from "../profile-kinds";
import { LG_SPEAKER_INPUTS, LG_SPEAKER_MODES, speakerProfile } from "../speaker-kinds";
import {
    EQ_INFO,
    FUNC_INFO,
    PRODUCT_INFO,
    SETTING_INFO,
    SPEAKER_INFO,
    holdLg,
    lgExchange,
    type LgAnswers,
    type LgHold,
    type LgMessage
} from "../integrations/lg-speaker";
import { macsAt } from "../integrations/mac-locate";
import { DriverError, type Credentials, type DeviceDriver, type DeviceSnapshot } from "./contract";

export const LG_SPEAKER = "lg-speaker";

/** The one device a connection holds. */
const EXTERNAL_ID = "speaker";

const READ: readonly LgMessage[] = [
    SPEAKER_INFO,
    FUNC_INFO,
    EQ_INFO,
    SETTING_INFO,
    PRODUCT_INFO
].map((msg) => ({ cmd: "get", msg }));

const CANNOT = "A speaker cannot be told to do that.";

function addressOf(credentials: Credentials): string {
    const address = credentials.host?.trim() ?? "";
    if (!address) throw new DriverError("Enter the speaker's address.", "refused");
    return address;
}

const number = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
const flag = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const numbers = (value: unknown): number[] =>
    Array.isArray(value) ? value.filter((item): item is number => Number.isInteger(item)) : [];

function snapshot(
    name: string,
    model: string,
    state: DeviceSnapshot["state"],
    profile: DeviceSnapshot["profile"]
): DeviceSnapshot {
    return {
        externalId: EXTERNAL_ID,
        kind: "speaker",
        name: name || "LG speaker",
        model: model || null,
        firmware: null,
        state,
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true,
        profile
    };
}

/** What the local protocol's answers say, as the device everything else reads. */
export function lgSnapshot(answers: LgAnswers): DeviceSnapshot {
    const speaker = answers.get(SPEAKER_INFO) ?? {};
    const func = answers.get(FUNC_INFO) ?? {};
    const eq = answers.get(EQ_INFO) ?? {};
    const setting = answers.get(SETTING_INFO) ?? {};
    const product = answers.get(PRODUCT_INFO) ?? {};
    const level = number(speaker.i_vol);
    const power = flag(speaker.b_powerstatus);
    return snapshot(
        text(speaker.s_user_name) || text(setting.s_user_name),
        text(product.s_model_name),
        power === null ? "unknown" : power ? "on" : "off",
        speakerProfile({
            power,
            volume: level === null ? null : { level, max: number(speaker.i_vol_max) ?? 100 },
            muted: flag(speaker.b_mute),
            input: number(func.i_curr_func),
            inputs: numbers(func.ai_func_list),
            mode: number(eq.i_curr_eq),
            modes: numbers(eq.ai_eq_list),
            playback: false
        })
    );
}

async function castSnapshot(address: string): Promise<DeviceSnapshot | null> {
    // Absent on a Polaris older than this app.
    const read = await host.tvControl.castRead?.(address);
    if (!read) return null;
    return snapshot(
        read.name,
        read.model,
        "unknown",
        speakerProfile({
            power: null,
            volume: read.volume === null ? null : { level: read.volume, max: 100 },
            muted: read.muted,
            input: null,
            inputs: [],
            mode: null,
            modes: [],
            playback: read.playing
        })
    );
}

/** How long a held connection's answers stand before they are asked again: a
 *  little under the account's reconciliation. */
const ASK_AGAIN_MS = 4 * 60 * 1000;
/** How long the answers to something sent on a held connection are given. */
const ANSWER_MS = 800;

/** A listened-to speaker: its one connection, and what was heard on it. */
interface Held {
    readonly link: LgHold;
    readonly answers: Map<string, Record<string, unknown>>;
    askedAt: number;
}

const held = new Map<string, Held>();

/** Send these and collect the answers: on the held connection where the speaker
 *  is listened to, else on one of its own. */
async function exchange(address: string, messages: readonly LgMessage[]): Promise<LgAnswers> {
    const entry = held.get(address);
    if (!entry) return lgExchange(address, messages, SPEAKER_INFO);
    entry.link.send(messages);
    await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
    return entry.answers;
}

/** The speaker by whichever way it answers. */
async function read(address: string): Promise<{ cast: boolean; device: DeviceSnapshot }> {
    const entry = held.get(address);
    if (entry) {
        if (Date.now() - entry.askedAt >= ASK_AGAIN_MS) {
            entry.askedAt = Date.now();
            await exchange(address, READ);
        }
        return { cast: false, device: lgSnapshot(entry.answers) };
    }
    try {
        return { cast: false, device: lgSnapshot(await lgExchange(address, READ, SPEAKER_INFO)) };
    } catch (error) {
        if (!(error instanceof DriverError) || error.kind !== "unreachable") throw error;
        const device = await castSnapshot(address);
        if (!device) throw error;
        return { cast: true, device };
    }
}

/** The number a choice word stands for: a known name, or `INPUT_23`. */
function indexOf(names: Readonly<Record<number, string>>, word: string): number | null {
    const known = Object.keys(names).find((key) => names[Number(key)] === word);
    if (known !== undefined) return Number(known);
    const numbered = /_(\d+)$/.exec(word);
    return numbered ? Number(numbered[1]) : null;
}

/** The `set` a change to one property is, on the local protocol. */
export function lgChange(property: string, value: unknown): LgMessage | null {
    const set = (msg: string, data: Record<string, unknown>): LgMessage => ({
        cmd: "set",
        msg,
        data
    });
    if (property === "volume" && typeof value === "number") {
        return set(SPEAKER_INFO, { i_vol: value });
    }
    if (property === "muted" && typeof value === "boolean") {
        return set(SPEAKER_INFO, { b_mute: value });
    }
    if (property === "power" && (value === POWER_ON || value === POWER_OFF)) {
        return set(SPEAKER_INFO, { b_powerkey: value === POWER_ON });
    }
    if (property === "source" && typeof value === "string") {
        const index = indexOf(LG_SPEAKER_INPUTS, value);
        return index === null ? null : set(FUNC_INFO, { i_curr_func: index });
    }
    if (property === "sound_mode" && typeof value === "string") {
        const index = indexOf(LG_SPEAKER_MODES, value);
        return index === null ? null : set(EQ_INFO, { i_curr_eq: index });
    }
    return null;
}

async function act(
    credentials: Credentials,
    action: DeviceAction,
    command: unknown
): Promise<void> {
    const address = addressOf(credentials);
    const parsed = profileCommandSchema.safeParse(command);
    const change =
        action === "turn-on" || action === "turn-off"
            ? { property: "power", value: action === "turn-on" ? POWER_ON : POWER_OFF }
            : action === "set-option" && parsed.success
              ? parsed.data
              : null;
    if (!change) throw new DriverError(CANNOT, "refused");

    const { cast, device } = await read(address);
    const known = device.profile?.properties.find((entry) => entry.id === change.property);
    if (!known?.writable) {
        throw new DriverError(
            change.property === "power"
                ? "This speaker cannot be switched on or off over the network."
                : CANNOT,
            "refused"
        );
    }
    if (cast) {
        await host.tvControl.castSet?.(address, {
            ...(change.property === "volume" ? { volume: Number(change.value) } : {}),
            ...(change.property === "muted" ? { muted: change.value === true } : {}),
            ...(change.property === "playback"
                ? { playback: change.value === "PAUSE" ? "pause" : "play" }
                : {})
        });
        return;
    }
    const message = lgChange(change.property, change.value);
    if (!message) throw new DriverError(CANNOT, "refused");
    // The state is asked for after, so the connection stays open until the
    // speaker has taken the change.
    const answers = await exchange(address, [message, { cmd: "get", msg: SPEAKER_INFO }]);
    if (change.property !== "power") return;
    // A speaker can take the message and stay as it was (one playing in a group
    // follows the group's main unit), so a power change is done only once the
    // speaker says so: it is read once more after a moment before saying not.
    const wanted = change.value === POWER_ON;
    if (powerTook(answers, wanted)) return;
    await new Promise((resolve) => setTimeout(resolve, POWER_SETTLE_MS));
    const again = await exchange(address, [{ cmd: "get", msg: SPEAKER_INFO }]);
    if (powerTook(again, wanted)) return;
    throw new DriverError(wanted ? STAYED_OFF : STAYED_ON, "refused");
}

const POWER_SETTLE_MS = 1_500;
/** How long a new held connection is given to say how the speaker is. */
const ANSWER_WAIT_MS = 4_000;
const STAYED_ON =
    "The speaker stayed on. If it plays as part of a group, switch off the group's main speaker.";
const STAYED_OFF =
    "The speaker stayed off. If it plays as part of a group, switch on the group's main speaker.";

/** Whether the speaker's answer has it in the power state asked for. One that
 *  does not report its power is taken at its word. */
export function powerTook(answers: LgAnswers, wanted: boolean): boolean {
    const power = flag(answers.get(SPEAKER_INFO)?.b_powerstatus);
    return power === null || power === wanted;
}

export const lgSpeakerDriver: DeviceDriver = {
    connection: LG_SPEAKER,
    /** Hear the speaker over one held connection, which it writes to when its
     *  own controls are used (google/python-temescal, as Home Assistant's
     *  `lg_soundbar` takes it). One that only answers Cast refuses it and is
     *  polled. */
    async listen(credentials, changed, signal, live) {
        const address = addressOf(credentials);
        const answers = new Map<string, Record<string, unknown>>();
        let lost = () => {};
        let first = () => {};
        const closed = new Promise<void>((resolve) => (lost = resolve));
        const answered = new Promise<void>((resolve) => (first = resolve));
        const link = await holdLg(
            address,
            (message) => {
                if (!message.data) return;
                const before = answers.get(message.msg);
                const next = { ...before, ...message.data };
                if (JSON.stringify(before) === JSON.stringify(next)) return;
                answers.set(message.msg, next);
                if (answers.has(SPEAKER_INFO)) first();
                if (held.get(address)?.answers === answers) changed([EXTERNAL_ID]);
            },
            () => lost()
        );
        const entry: Held = { link, answers, askedAt: Date.now() };
        const abort = () => link.close();
        signal.addEventListener("abort", abort, { once: true });
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            if (signal.aborted) return;
            link.send(READ);
            const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, ANSWER_WAIT_MS)));
            await Promise.race([answered, closed, late]);
            if (!answers.has(SPEAKER_INFO)) {
                throw new DriverError("The speaker did not answer on the network.", "unreachable");
            }
            held.set(address, entry);
            live(true);
            // What moved while nothing was heard is read now.
            changed([EXTERNAL_ID]);
            await closed;
        } finally {
            clearTimeout(timer);
            if (held.get(address) === entry) held.delete(address);
            signal.removeEventListener("abort", abort);
            link.close();
        }
    },
    async verify(credentials) {
        await read(addressOf(credentials));
    },
    async list(credentials) {
        return [(await read(addressOf(credentials))).device];
    },
    silentWhenOff: true,
    act: (credentials, _device, action, command) => act(credentials, action, command),
    async discover() {
        // Absent on a Polaris older than this app.
        const units = (await host.tvControl.speakerFound?.()) ?? [];
        const macs = await macsAt(units.map((unit) => unit.address));
        return units.map((unit) => ({
            name: unit.name,
            model: unit.model,
            mac: macs.get(unit.address) ?? null,
            address: unit.address
        }));
    }
};
