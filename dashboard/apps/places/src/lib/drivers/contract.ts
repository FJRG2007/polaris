/**
 * What a driver is, and the only vocabulary one is allowed to speak.
 *
 * Everything above a driver - the service, the actions, every screen - knows
 * `device-kinds` and nothing else. A driver's whole job is to turn one make's
 * numbering, naming and quirks into these words, once, in one file. That is what
 * makes a second make a file and a registry entry rather than a change to a
 * screen, and it is what stops "Nuki" appearing in a component three releases
 * from now.
 *
 * Server-only: a driver holds somebody's credentials and talks to their house.
 */

import type {
    LitterView,
    AirSettings,
    LightSettings,
    ApplianceView,
    ClimateSettings,
    DeviceCommand,
    DeviceAction,
    DeviceKind,
    DeviceReach,
    DeviceState,
    DoorState,
    ProfileView,
    SwitchSettings
} from "../device-kinds";

/** The fields a connection asked for, by the key the registry gave them. Opaque
 *  to everything except the driver that named them. */
export type Credentials = Readonly<Record<string, string>>;

/**
 * What went wrong, in a sentence a reader can act on, plus which sort of wrong.
 *
 * The sort is the reason this is not a plain Error. A refused credential has to
 * mark the account and offer the one button that fixes it; a device that would
 * not answer has to leave everything exactly where it was and be tried again in
 * half a minute. Telling a house those are the same thing is how a network blip
 * disconnects somebody's front door.
 *
 * `lapsed` is the account's own standing at the maker rather than the key: a
 * paid or trial plan the connection runs on has run out. Like a refused key it
 * stops every device on the account until somebody acts, but the fix is in the
 * maker's console, not a new credential typed here.
 *
 * `reached` is what a list still read another way while the account itself was
 * refused - devices answering on this network when the maker's cloud is not -
 * so they keep their state and keep being operated while the account says what
 * is wrong with it.
 */
export class DriverError extends Error {
    readonly kind: "unauthorized" | "lapsed" | "unreachable" | "refused";
    readonly reached: readonly DeviceSnapshot[] | null;

    /** When the other side will take a sign-in again (epoch ms), where it said
     *  to wait: the account is read again then, and not signed in to sooner. */
    readonly retryAt: number | null;

    constructor(
        message: string,
        kind: DriverError["kind"],
        reached: readonly DeviceSnapshot[] | null = null,
        retryAt: number | null = null
    ) {
        super(message);
        this.name = "DriverError";
        this.kind = kind;
        this.reached = reached;
        this.retryAt = retryAt;
    }
}

/** One device as its account describes it now. Nothing here is the vendor's own
 *  vocabulary: that was translated on the way out of the driver. */
export interface DeviceSnapshot {
    readonly externalId: string;
    readonly kind: DeviceKind;
    readonly name: string;
    readonly model: string | null;
    readonly firmware: string | null;
    readonly state: DeviceState;
    readonly doorState: DoorState;
    readonly batteryPercent: number | null;
    readonly batteryCritical: boolean;
    /** Whether the account could reach it when asked. A device nobody can reach
     *  still draws, saying so, rather than disappearing off a screen. */
    readonly online: boolean;
    /** What it last read, for a device that measures rather than does - a
     *  contact, a temperature, a movement detector. Null for everything that has
     *  a state instead, which is most of them. */
    readonly value?: string | null;
    /** What that reading is in, as its own maker wrote it. */
    readonly unit?: string | null;
    /** Nothing has been heard from it since this process started: its state,
     *  reading, battery and settings say nothing, and what was last stored
     *  stands. */
    readonly unheard?: boolean;
    /** How an air conditioner is set and what it can be set to. Its room
     *  temperature is `value`, in `unit`, like any other thermometer's. */
    readonly climate?: ClimateSettings | null;
    /** How a purifier or humidifier is set, what it can be set to and what it
     *  measures. Its headline figure is also `value`, in `unit`. */
    readonly air?: AirSettings | null;
    /** How bright, warm and colored a light is, and what it accepts. Null or
     *  absent for a light that only switches. */
    readonly light?: LightSettings | null;
    /** What a kitchen appliance is doing, as far as it says. */
    readonly appliance?: ApplianceView | null;
    /** What a litter box is doing, how full it is and who used it. */
    readonly litter?: LitterView | null;
    /** A switch's or a socket's settings beside on and off, as far as it
     *  reports them: power-on state, indicator, child lock, timer. */
    readonly switchSettings?: SwitchSettings | null;
    /** Every property an appliance that describes itself reports and accepts,
     *  for a `machine` or `equipment` (`profile-kinds`). */
    readonly profile?: ProfileView | null;
    /** Whether it was read on this network or through the maker's cloud, for
     *  a make that can be reached both ways. Absent for every other make. */
    readonly reach?: DeviceReach | null;
}

/** One thing that happened, as the vendor's own record of it. */
export interface DeviceHistoryEntry {
    /** The vendor's id for this entry, which is what makes re-reading their log
     *  idempotent rather than duplicating a month of it. */
    readonly externalId: string;
    readonly deviceExternalId: string;
    readonly action: string;
    readonly actor: string | null;
    readonly via: string;
    readonly outcome: string;
    readonly note: string | null;
    readonly at: Date;
}

/**
 * One attempt at pairing, as it was started.
 *
 * `state` travels to the browser and comes back with every poll, so the server
 * keeps nothing between the two and a restart in the middle loses nothing. The
 * price is the rule: it is shown to whoever is pairing, so it never holds a
 * secret - a token for a code on the screen, an address, never a credential.
 */
export interface PairingStart {
    readonly state: Readonly<Record<string, string>>;
    /** What the code on the screen says, for a pairing that is scanned. */
    readonly qr?: string;
}

/**
 * A step a pairing needs before it can finish, beyond the one it started with:
 * a file somebody has to upload. `state` replaces what the dialog sends back on
 * the next poll; `summary` is what the attempt saw so far, in words with
 * nothing private in them; `skippable` says the attempt can also finish
 * without the step.
 */
export interface PairingNext {
    readonly step: "file";
    readonly state: Readonly<Record<string, string>>;
    readonly summary: string;
    readonly skippable: boolean;
    /** Where the attempt looked, for a cloud with regions: the country picked
     *  (a code, or "" for none), the AWS code of the region asked first, and
     *  whether one of the maker's own services failed on the account. */
    readonly asked?: PairingAsked;
    /** Every place the attempt looked, in order, with what each answered: the
     *  same as `summary`, as data the dialog can say in the reader's words. */
    readonly lookups?: readonly PairingLookup[];
    /** Units of the make found on Polaris's own network while looking: a way
     *  in that needs no file, offered before the file is. */
    readonly local?: readonly DiscoveredUnit[];
}

/** One place a pairing looked, and what it answered. Nothing private: a
 *  name for the place, a region code, a count, model codes, a failure. */
export interface PairingLookup {
    readonly where: string;
    readonly region?: string;
    /** How many it listed, or null where it could not be read. */
    readonly count: number | null;
    readonly models: readonly string[];
    /** Why it could not be read: `HTTP 500`, `HTTP 401/403`, `network` or
     *  `format`. */
    readonly failure?: string;
}

export interface PairingAsked {
    readonly country: string;
    readonly region: string;
    readonly homeIdBroken: boolean;
}

/** Devices found in another region than the one the country's accounts are
 *  in: the country, the region asked (AWS code) and the one they were in. */
export interface PairingFoundIn {
    readonly country: string;
    readonly asked: string;
    readonly found: string;
}

/** Whether the other side has said yes yet. Not yet is the normal answer, asked
 *  again a few seconds later until the attempt runs out - or a step of its own
 *  that the dialog draws before asking again. */
export type PairingPoll =
    | { readonly done: false; readonly next?: PairingNext }
    | {
          readonly done: true;
          readonly credentials: Credentials;
          /** Model codes found that are listed but cannot be fully operated
           *  yet, for the dialog to name rather than leave to be discovered. */
          readonly unsupported?: readonly string[];
          /** Where the devices were found, when it was not where they were
           *  first looked for - for the dialog to say. */
          readonly foundIn?: PairingFoundIn;
      };

/**
 * Connecting by something somebody does rather than something they type: a code
 * scanned with an app, a button pressed on a bridge.
 *
 * `start` is handed the connection's typed fields (a user code, a bridge's
 * address) and begins the attempt; `poll` asks whether it has been accepted and,
 * once it has, returns the credentials to store - which are then proved with
 * `verify` exactly like typed ones, so nothing is stored that does not work.
 */
export interface DevicePairing {
    start(fields: Credentials): Promise<PairingStart>;
    poll(fields: Credentials, state: Readonly<Record<string, string>>): Promise<PairingPoll>;
    /**
     * Read a file uploaded at a `file` step (`PairingNext`), from the path it
     * was saved to, and answer what to add to the state for the next poll.
     * What it reads stays on the server and comes back as a handle
     * (`pairing-vault.ts`): the state is shown to the browser.
     * The file is deleted by the caller as soon as this returns.
     */
    file?(path: string): Promise<Readonly<Record<string, string>>>;
}

/** A hardware address to wake, and the IP it was last at ("" when unknown). */
export interface WakeTarget {
    readonly mac: string;
    readonly address: string;
}

/** One write to one device, as `act` is told it. */
export interface DeviceWrite {
    readonly device: { readonly externalId: string; readonly kind: string };
    readonly action: DeviceAction;
    readonly command?: DeviceCommand;
}

/** How writes made at the same moment are sent (`write-batch.ts`). */
export interface DeviceBatching {
    /** The physical unit behind a device, where several rows share one. */
    readonly unit?: (externalId: string) => string;
    /** Devices of one account share requests, not only one device's writes. */
    readonly hub?: boolean;
    /**
     * Send two or more writes in as few requests as the protocol allows, in
     * order, answering one outcome per write. A throw fails them all. Absent,
     * they are sent one at a time through `act`.
     */
    send?(
        credentials: Credentials,
        writes: readonly DeviceWrite[]
    ): Promise<PromiseSettledResult<void>[]>;
}

/**
 * One way of reaching one make's devices.
 *
 * `verify` is separate from `list` on purpose even where they are the same call:
 * a credential is proved before it is stored, never after, because a token that
 * is refused must not become the connection - the screen after it would show a
 * house with no doors and no reason given.
 *
 * `history` and `probe` are optional because they are genuinely optional. Not
 * every make keeps a log worth reading, and not every make can be told to go and
 * ask a device to speak up. A driver that cannot do either is a driver, not a
 * broken one.
 */
interface DriverBase {
    /** The connection id from the registry this implements. */
    readonly connection: string;
    /**
     * Prove the credentials, and hand back what to store where proving them
     * produced something new.
     *
     * Most drivers return nothing and what was typed is what is kept. A bridge
     * paired with a button is the exception: what was typed is an address, and
     * what the bridge handed back once its button was pressed - a key, the
     * certificate it answered with - is what every later call needs. Pairing
     * lives here, inside the driver, so the form stays a list of fields.
     */
    verify(credentials: Credentials): Promise<Credentials | void>;
    /**
     * Which account at the maker these credentials sign in to - a Tuya uid, a
     * Philips user id - for a connection made by signing in to one. The same
     * account connected again (a QR code scanned twice, a poll retried while the
     * first answer was still being written) is then the connection already here,
     * given the new sign-in, rather than a second one listing the same devices.
     * Null where the credentials do not say.
     */
    identity?(credentials: Credentials): string | null;
    list(credentials: Credentials): Promise<DeviceSnapshot[]>;
    /** Whether its devices stop answering when they are switched off, so one
     *  that stays silent is written as off rather than left as last read. */
    readonly silentWhenOff?: boolean;
    history?(credentials: Credentials, limit: number): Promise<DeviceHistoryEntry[]>;
    /**
     * Ask the devices to report where they are, rather than reading what was last
     * heard from them.
     *
     * Only ever called because somebody pressed something. On a lock this means
     * waking it over its radio, which is what empties its battery - a driver that
     * let a timer do this would flatten a door in a month.
     */
    probe?(credentials: Credentials, externalIds: readonly string[]): Promise<void>;
    /**
     * Switching on a device that did not answer, for one that can be woken over
     * the network. `targets` are the hardware addresses it is known by; `retry`
     * sends the switch-on again. Throws what the person should do when it stays
     * off.
     */
    wake?(targets: readonly WakeTarget[], retry: () => Promise<void>): Promise<void>;
    readonly batching?: DeviceBatching;
    act(
        credentials: Credentials,
        device: { readonly externalId: string; readonly kind: string },
        action: DeviceAction,
        /** What to set, for the actions that set something - a mode, a
         *  temperature. Already checked against the unit's own settings, and
         *  always the device's own kind's. */
        command?: DeviceCommand
    ): Promise<void>;
    /** Present on a connection made by pairing rather than by typing. */
    readonly pair?: DevicePairing;
    /**
     * Credentials that age: a sign-in whose token lapses and is traded for a new
     * one. Handed what is stored before every use; answers the replacement once
     * the old one is close to its end, and null while it is still good. The
     * account layer stores what comes back, so a driver never writes anything.
     */
    renew?(credentials: Credentials): Promise<Credentials | null>;
    /**
     * Where a reconnect puts the same devices under new ids - a Matter device
     * paired again is a new node - as a map from an old external id to its new
     * one (null to leave it). Absent, or null back, where the ids do not move.
     */
    carryIds?(
        previous: Credentials,
        next: Credentials
    ): ((externalId: string) => string | null) | null;
    /** Tell the other side this connection is gone, where it keeps a sign-in of
     *  its own. Best effort: the account is removed whether or not it answers. */
    forget?(credentials: Credentials): Promise<void>;
    /**
     * The units this connection can find on the network by itself, for the
     * connect dialog to offer before anything is typed. Present only where the
     * make answers a scan (`DeviceConnection.discovery` in the registry).
     */
    discover?(): Promise<DiscoveredUnit[]>;
    /** Where one of its units is now, found by its hardware address in the
     *  make's own way, or null. Used when an address field holds a MAC
     *  (`driver-addresses.ts`). */
    locate?(mac: string): Promise<string | null>;
}

/**
 * How Places learns of a change nobody asked for - a press at the wall, the
 * maker's own app. Every driver says one of the two: it hears them (`listen`),
 * or why it can only poll (`polledBecause`).
 */
export type DeviceDriver = DriverBase &
    (
        | {
              /**
               * Hear the devices change as it happens: a local socket, a hub's
               * event stream, a broker's subscription. Calls `changed` with the
               * external ids that changed, or none when it cannot tell which.
               * Calls `live(true)` while every change of every device on the
               * account arrives, which slows the account's poll to a
               * reconciliation; `live(false)` when that stops. Resolves when the
               * channel closes or `signal` aborts; rejects, with a
               * `DriverError`, only when it could not be opened. What changed is
               * read through `list`, the one path every reading takes
               * (`device-push.ts`).
               */
              listen(
                  credentials: Credentials,
                  changed: (externalIds: readonly string[]) => void,
                  signal: AbortSignal,
                  live: (covered: boolean) => void
              ): Promise<void>;
              readonly polledBecause?: never;
          }
        | {
              /** Why this make is only polled: what its vendor does not offer,
               *  or what Polaris does not do with it yet. */
              readonly polledBecause: string;
              readonly listen?: never;
          }
    );

/** A unit a scan found: what it calls itself and where it is. */
export interface DiscoveredUnit {
    readonly name: string;
    readonly model: string;
    /** `AA:BB:CC:DD:EE:FF`, or null when neither the unit nor the host's
     *  neighbor table said. */
    readonly mac: string | null;
    readonly address: string;
    /** The network the unit is on when that is one Polaris joins as a leg;
     *  absent on Polaris's own network. */
    readonly network?: UnitNetwork;
}

/** A network Polaris joins as a leg, as a found unit names it: its CIDR
 *  ("10.20.0.0/24"), its VLAN, and the name the router's screen gave it. */
export interface UnitNetwork {
    readonly cidr: string;
    readonly vlan: number;
    readonly name: string | null;
}
