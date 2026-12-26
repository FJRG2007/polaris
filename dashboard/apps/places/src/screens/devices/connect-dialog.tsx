"use client";

/**
 * Connecting something the devices at a place are reached through.
 *
 * The make and the way in are two questions, not one, and both are the reader's
 * to answer. A lock maker is a web account reachable from anywhere and a box on
 * the same network answering in milliseconds; a switch maker is a cloud project
 * and a key on the device itself. Which of those somebody has - and which they
 * are willing to depend on - is not something a form can work out for them, so it
 * is asked, with what each one costs written next to it.
 *
 * Everything below those two questions is drawn from the registry: the fields, the
 * hints, what is a secret and what is an address, and the steps for the part that
 * genuinely is not Polaris' to do. Adding a make adds no markup here.
 *
 * Some ways in are done rather than typed: a code scanned with the maker's app, a
 * button pressed on a bridge, a code the maker emails. Those declare `pairing`
 * in the registry, and this dialog draws the step for them - the code to scan,
 * the wait, or a box for the emailed code. A scan or a button is asked about on
 * its own every few seconds, so nobody has to press anything once they have
 * scanned; an emailed code is sent once it is typed, and a wrong one leaves the
 * box there to try again. An attempt that runs out stops and offers a new one.
 * Which kind of step, how often and for how long are the registry's; nothing
 * here names a make.
 *
 * A pairing can also ask for a file after its first step - Philips' fan and
 * heater cloud needs a value read out of the maker's own app. The poll answers
 * that step with what it saw so far, the dialog says why the file is needed and
 * where to get it, streams it to `/api/home/pairing/file` (an action carries a
 * megabyte; an app is a hundred times that) and polls again with what comes
 * back - a handle to what was read, never the value. Where the attempt found
 * something already, it can also go on without the file.
 *
 * A credential is written once and never shown again. There is no reveal and no
 * masked copy of it in a field on the next visit: it is a key to somebody's front
 * door, and a screen that can print it back is a screen somebody can be walked
 * into opening.
 */

import Link from "next/link";
import * as actions from "../actions";
import * as kinds from "../../lib/device-kinds";
import type { DeviceView } from "../../lib/device-kinds";
import * as registry from "../../lib/device-connections";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DeviceAccountView } from "../../lib/device-accounts";
import { ExternalLink, Loader2, RefreshCw, Upload } from "lucide-react";
import {
    Badge,
    Button,
    CatalogList,
    CatalogPicked,
    ChoiceCard,
    cn,
    CountryFlag,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    foldSearch,
    Input,
    SearchField,
    Select,
    type CatalogEntry,
    CodeInput,
    justCompleted
} from "@polaris/ui";
import { FoundUnits } from "./found-units";
import { LgSpeakers } from "./lg-speakers";
import { usePlacesT } from "../use-places-t";
import { MatterScan } from "../matter-scan";
import { AddressInput } from "./address-input";
import { hostUi } from "@polaris/app-host/client";
import { englishPlaces } from "../../../messages";
import type { PlacesTranslator } from "../../lib/i18n";
import type { DiscoveredUnit } from "../../lib/drivers/contract";
import { philipsCountryGuess } from "../../lib/integrations/philips-regions";
import type { PairingAsked, PairingFoundIn, PairingLookup } from "../../lib/drivers/contract";

const { useChooseFiles } = hostUi.filePicker;

const { runAction } = hostUi.runAction;
const { IntegrationLogo } = hostUi.logos;
const { QRCodeSVG } = hostUi.qrCode;
const { useDisplayFormat } = hostUi.displayFormat;

/** One attempt at pairing, as the server started it. */
interface Pairing {
    readonly state: Record<string, string>;
    readonly qr?: string;
}

/** A file the attempt asked for after its first step. */
interface FileStep {
    readonly state: Record<string, string>;
    readonly summary: string;
    readonly skippable: boolean;
    /** Where the attempt looked before asking for it. */
    readonly asked?: PairingAsked;
    /** Every place it looked, with what each answered. */
    readonly lookups?: readonly PairingLookup[];
    /** Units of the make found on this network, offered before the file. */
    readonly local?: readonly DiscoveredUnit[];
}

/** What a poll answered, as far as finishing goes. */
interface PollAnswer {
    readonly error?: string;
    readonly waiting?: boolean;
    readonly confirmed?: boolean;
    readonly next?: FileStep;
    readonly unsupported?: string[];
    readonly foundIn?: PairingFoundIn;
    readonly devices?: DeviceView[];
    readonly accounts?: DeviceAccountView[];
}

/** The time zones and languages that say where the reader probably is, most
 *  trusted first: the zone they chose in Polaris, this browser's zone, this
 *  browser's languages, then the language they read Polaris in. */
function whereabouts(chosenZone: string, locale: string) {
    let browserZone: string | null = null;
    try {
        browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || null;
    } catch {
        browserZone = null;
    }
    const languages = typeof navigator === "undefined" ? [] : [...navigator.languages];
    return {
        timeZones: [chosenZone && chosenZone !== "auto" ? chosenZone : null, browserZone],
        locales: [...languages, locale]
    };
}

/** Send a file to the pairing's file step and answer the state it adds, or
 *  the refusal to show. */
async function uploadPairingFile(
    connection: string,
    file: File
): Promise<{ state?: Record<string, string>; error?: string }> {
    try {
        const response = await fetch(
            `/api/home/pairing/file?connection=${encodeURIComponent(connection)}`,
            {
                method: "POST",
                headers: { "content-type": "application/octet-stream" },
                body: file
            }
        );
        const body = (await response.json().catch(() => ({}))) as {
            state?: Record<string, string>;
            error?: string;
        };
        if (!response.ok || !body.state) return { error: body.error ?? "" };
        return { state: body.state };
    } catch {
        return { error: "" };
    }
}

/** A make's name as the picker shows it: its own, or the words for the
 *  catch-all that is not a make. */
function brandWords(brand: string, t: PlacesTranslator): string {
    return brand === englishPlaces("connections.brandMqtt") ? t("connections.brandMqtt") : brand;
}

/** What comes back once something is connected: everything the screen behind this
 *  has to redraw, so it never has to go and ask again. Either can be missing -
 *  the sign-in went through but reading its devices failed - and the next
 *  background read fills in what is missing. */
export interface Connected {
    readonly devices?: DeviceView[];
    readonly accounts?: DeviceAccountView[];
}

/** What a make brings in, as one line. Written once because the card shows it and
 *  carries the same words as its own title, and two of those drifting apart is a
 *  tooltip that says something the row does not. */
function kindsOf(entry: registry.DeviceBrand, t: PlacesTranslator): string {
    const named = entry.kinds.map((kind) => kinds.kindText(kind, t).toLowerCase());
    return [...named, ...(entry.cameras ? [t("connect.cameras")] : [])].join(", ");
}

/** The names a make is also sold under and the apps people set it up with, as
 *  one line - "Comfee - MSmartHome app" - or nothing where it has neither. */
function knownAs(entry: registry.DeviceBrand, t: PlacesTranslator): string {
    const apps =
        entry.apps.length > 0
            ? t("connect.apps", { apps: entry.apps.join(", "), count: entry.apps.length })
            : "";
    return [entry.soldAs.join(", "), apps].filter(Boolean).join(" - ");
}

/** Case and accents folded away, so "cancion" finds "Canción". */
const folded = foldSearch;

/**
 * The makes that answer what was typed, the way Home Assistant's "add
 * integration" list does: every word has to be somewhere in the make's name, what
 * it brings in, or the names and words of its ways in - a word found nowhere
 * leaves nothing, rather than a list of near misses. Names that start with the
 * query come first, then the rest, each in alphabetical order.
 */
function matchingBrands(
    brands: readonly registry.DeviceBrand[],
    query: string,
    t: PlacesTranslator
): readonly registry.DeviceBrand[] {
    const words = folded(query).split(/\s+/).filter(Boolean);
    const named = (entry: registry.DeviceBrand) => folded(brandWords(entry.brand, t));
    const sorted = [...brands].sort((a, b) => named(a).localeCompare(named(b)));
    if (words.length === 0) return sorted;
    const matches = sorted.filter((entry) => {
        const ways = registry.connectionsOfBrand(entry.brand);
        const haystack = folded(
            [
                brandWords(entry.brand, t),
                kindsOf(entry, t),
                ...ways.flatMap((way) => [
                    way.label,
                    ...(way.soldAs ?? []),
                    ...(way.apps ?? []),
                    registry.connectionWords(t, way).label,
                    ...(way.search ?? [])
                ])
            ].join(" ")
        );
        return words.every((word) => haystack.includes(word));
    });
    const lead = words.join(" ");
    return [
        ...matches.filter((entry) => named(entry).startsWith(lead)),
        ...matches.filter((entry) => !named(entry).startsWith(lead))
    ];
}

function Field({
    connection,
    field,
    value,
    onChange,
    asMac,
    onMacChange
}: {
    connection: registry.DeviceConnection;
    field: registry.ConnectionField;
    value: string;
    onChange: (value: string) => void;
    /** An address field being given a MAC. */
    asMac: boolean;
    onMacChange: (asMac: boolean) => void;
}) {
    const t = usePlacesT();
    const words = registry.fieldWords(t, connection, field);
    const [typing, setTyping] = useState(false);
    const issue = registry.fieldIssue(field, value, t, words.label, asMac);
    // A MAC half typed is unfinished while the box has the caret, and its
    // digits are counted in it; it is only called short once it is left.
    const shownIssue = asMac && typing && issue === t("connections.macShort") ? null : issue;
    const Wrapper = field.address === true || field.format === "matter" ? "div" : "label";
    return (
        <Wrapper className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">
                {words.label}
                {field.optional === true ? (
                    <span className="text-foreground-subtle"> {t("deviceDialog.optional")}</span>
                ) : (
                    <span className="text-danger"> *</span>
                )}
            </span>
            {field.address === true ? (
                <AddressInput
                    value={value}
                    onChange={onChange}
                    mode={asMac ? "mac" : "ip"}
                    onModeChange={(mode) => onMacChange(mode === "mac")}
                    label={words.label}
                    placeholder={words.placeholder}
                    onFocusChange={setTyping}
                />
            ) : field.choices ? (
                <Select
                    value={value || field.defaultValue || ""}
                    onValueChange={onChange}
                    options={(words.choices ?? []).map((choice) => ({
                        value: choice.value,
                        label: choice.label,
                        icon: field.countries ? <CountryFlag code={choice.value} /> : undefined
                    }))}
                    aria-label={words.label}
                />
            ) : (
                <Input
                    type={
                        field.secret === true
                            ? "password"
                            : field.format === "email"
                              ? "email"
                              : "text"
                    }
                    value={value}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={words.placeholder}
                    onChange={(event) => onChange(event.target.value)}
                    onBlur={() => {
                        const normalized = registry.normalizeField(field, value);
                        if (normalized !== value) onChange(normalized);
                    }}
                    aria-label={words.label}
                />
            )}
            {field.format === "matter" ? <MatterScan onCode={onChange} /> : null}
            {asMac ? (
                <span className="text-xs text-foreground-subtle">
                    {t("connect.address.macHint")}
                </span>
            ) : (
                words.hint && <span className="text-xs text-foreground-subtle">{words.hint}</span>
            )}
            {shownIssue && <span className="text-xs text-danger">{shownIssue}</span>}
        </Wrapper>
    );
}

export function ConnectDialog({
    open,
    reconnect,
    start = null,
    onClose,
    onConnected,
    accounts = [],
    onAdded = () => undefined
}: {
    open: boolean;
    /** The house's connections, so a speaker already added is not offered. */
    accounts?: readonly DeviceAccountView[];
    /** A speaker added from inside the dialog, which stays open. */
    onAdded?: (result: Connected) => void;
    /** The way in to open on rather than the list of makes: the one a failing
     *  account is being switched to. */
    start?: string | null;
    /** The account being given a new credential, where that is what this is. Its
     *  connection cannot change: a token is replaced, a way in is not. */
    reconnect: DeviceAccountView | null;
    onClose: () => void;
    onConnected: (result: Connected) => void;
}) {
    const t = usePlacesT();
    const format = useDisplayFormat();
    const brands = useMemo(() => registry.deviceBrands(), []);
    /** No make until one is picked from the list: the list is the first step. */
    const [brand, setBrand] = useState("");
    const [chosen, setChosen] = useState("");
    const [query, setQuery] = useState("");
    const shown = useMemo(() => matchingBrands(brands, query, t), [brands, query, t]);
    const shownEntries = useMemo<CatalogEntry[]>(
        () =>
            shown.map((entry) => ({
                key: entry.brand,
                logo: (
                    <IntegrationLogo
                        slug={entry.logo}
                        className="size-6 w-8 shrink-0 object-contain"
                    />
                ),
                title: brandWords(entry.brand, t),
                lines: [kindsOf(entry, t), knownAs(entry, t)].filter(Boolean)
            })),
        [shown, t]
    );
    const picked = brands.find((entry) => entry.brand === brand) ?? null;
    /** The first step: the list of makes, before one is picked. */
    const choosing = !reconnect && !picked;
    const [label, setLabel] = useState("");
    const [fields, setFields] = useState<Record<string, string>>({});
    /** The address fields being given a MAC rather than an IP or a name. */
    const [macKeys, setMacKeys] = useState<readonly string[]>([]);
    const [saving, setSaving] = useState(false);
    // Each press is one attempt. Cancel ends the wait at once - finding a device
    // on the network can take a couple of minutes - and an answer that arrives
    // after it is dropped, rather than landing on a dialog that has moved on.
    const attempt = useRef(0);
    const act = async <T,>(
        call: () => Promise<T>,
        onError: (message: string) => void
    ): Promise<T | null> => {
        const mine = attempt.current;
        const result = await runAction(call, (message: string) => {
            if (attempt.current === mine) onError(message);
        });
        return attempt.current === mine ? result : null;
    };
    const cancel = () => {
        attempt.current += 1;
        setSaving(false);
        onClose();
    };
    const [error, setError] = useState("");
    /** The attempt being waited on, for a connection made by pairing. */
    const [pairing, setPairing] = useState<Pairing | null>(null);
    const [expired, setExpired] = useState(false);
    /** Where a scanned code stands once the other side said yes: the sign-in
     *  is stored and the devices are being read and taken over. */
    const [confirming, setConfirming] = useState(false);
    /** The code typed for a pairing that is emailed one. */
    const [code, setCode] = useState("");
    /** The addresses a code was sent to while this dialog is open, so an
     *  account that turns out empty can be told apart from the others tried. */
    const [triedEmails, setTriedEmails] = useState<readonly string[]>([]);
    /** The file the attempt asked for after its code, and the one chosen. */
    const [fileStep, setFileStep] = useState<FileStep | null>(null);
    const [chosenFile, setChosenFile] = useState<File | null>(null);
    const [chooseFiles, chooser] = useChooseFiles();
    /** A connection made with models it cannot fully operate yet: said once,
     *  before the dialog closes, rather than left to be found row by row. */
    const [finished, setFinished] = useState<{
        readonly result: Connected;
        readonly unsupported: readonly string[];
        readonly foundIn?: PairingFoundIn;
    } | null>(null);

    const connectionId = reconnect ? reconnect.connection : chosen;
    const connection = registry.deviceConnection(connectionId);
    const ofBrand = useMemo(() => registry.connectionsOfBrand(brand), [brand]);
    const complete = connection ? registry.fieldsComplete(connection, fields, macKeys) : false;
    const said = connection ? registry.connectionWords(t, connection) : null;

    /** What a poll needs that may change between renders without the attempt
     *  changing - the screen behind this hands a new callback every render, and
     *  restarting the wait for that would reset how long a code has left. */
    const latest = useRef({ label, fields, reconnect, onConnected });
    latest.current = { label, fields, reconnect, onConnected };

    // An account being reconnected is shown with what it was pointed at, since
    // that is what it is most likely to be pointed at again. Only what the
    // registry calls shown ever arrives here; a credential never does.
    useEffect(() => {
        setFields(reconnect ? { ...reconnect.settings } : {});
        const stored = reconnect ? registry.deviceConnection(reconnect.connection) : null;
        setMacKeys(
            stored && reconnect
                ? stored.fields
                      .filter((field) => registry.fieldMac(field, reconnect.settings[field.key]))
                      .map((field) => field.key)
                : []
        );
    }, [reconnect]);

    // A country is started on where the reader probably is, so it is a choice
    // they check rather than one they have to make; one already given stays.
    const zone = format.preferences.timeZone;
    useEffect(() => {
        const missing = (connection?.fields ?? []).filter(
            (field) => field.countries === true && !fields[field.key]
        );
        if (missing.length === 0) return;
        const guess = philipsCountryGuess(whereabouts(zone, t.locale));
        if (!guess) return;
        setFields((current) => {
            const next = { ...current };
            for (const field of missing) {
                // A guess the field does not list is no help: it would only
                // open the form on a complaint.
                const listed = !field.choices || field.choices.some((c) => c.value === guess);
                if (!next[field.key] && listed) next[field.key] = guess;
            }
            return next;
        });
    }, [connection, fields, zone, t.locale]);

    // Opened to switch a failing account over: straight to the way in it is
    // being switched to, with the make still changeable.
    useEffect(() => {
        if (!open || reconnect || !start) return;
        const way = registry.deviceConnection(start);
        if (!way) return;
        setBrand(way.brand);
        setChosen(way.id);
    }, [open, reconnect, start]);

    // A closed dialog is waiting for nothing.
    useEffect(() => {
        if (open) return;
        setBrand("");
        setChosen("");
        setQuery("");
        setPairing(null);
        setExpired(false);
        setConfirming(false);
        setCode("");
        setTriedEmails([]);
        setFinished(null);
        setFileStep(null);
        setChosenFile(null);
    }, [open]);

    // Ask whether the other side has agreed, every few seconds, until it has, it
    // refuses, or the attempt runs out.
    useEffect(() => {
        const steps = connection?.pairing;
        if (!open || !pairing || expired || !connection || !steps) return;
        // An emailed code is not waited on: it is sent when it is typed.
        if (steps.kind === "code") {
            const lapse = window.setTimeout(() => setExpired(true), steps.lifetimeMs);
            return () => window.clearTimeout(lapse);
        }
        let stopped = false;
        let asking = false;
        const ask = async () => {
            if (stopped || asking) return;
            asking = true;
            const now = latest.current;
            const result = await runAction(
                () =>
                    actions.pollDevicePairingAction({
                        connection: connection.id,
                        label: now.label,
                        fields: now.fields,
                        state: pairing.state,
                        accountId: now.reconnect?.id,
                        defer: true
                    }),
                setError
            );
            asking = false;
            // A poll that did not get through is asked again on the next tick;
            // the code on the screen is still good.
            if (!result) return;
            if (!result.error && result.confirmed) {
                // Accepted and stored: no more asking, and no running out while
                // the devices are read and moved over.
                if (stopped) return;
                stopped = true;
                window.clearInterval(timer);
                window.clearTimeout(lapse);
                setConfirming(true);
                const finished = await runAction(
                    () => actions.finishDevicePairingAction(),
                    setError
                );
                setConfirming(false);
                setPairing(null);
                setExpired(false);
                // The connection is made either way; devices a failed read
                // missed come with the next background read.
                setFields({});
                setLabel("");
                latest.current.onConnected({
                    devices: finished?.devices,
                    accounts: finished?.accounts
                });
                return;
            }
            if (!result.error && !result.waiting) {
                stopped = true;
                setPairing(null);
                setExpired(false);
                setFields({});
                setLabel("");
                latest.current.onConnected({
                    devices: result.devices ?? [],
                    accounts: result.accounts ?? []
                });
                return;
            }
            if (stopped) return;
            if (result.error) {
                stopped = true;
                setPairing(null);
                setError(result.error);
                return;
            }
            setError("");
        };
        const timer = window.setInterval(() => void ask(), steps.pollMs);
        const lapse = window.setTimeout(() => setExpired(true), steps.lifetimeMs);
        return () => {
            stopped = true;
            window.clearInterval(timer);
            window.clearTimeout(lapse);
        };
    }, [open, pairing, expired, connection]);

    /** A make with one way in is not a question, so the second list is only drawn
     *  where there is something to weigh up - and picking a make always settles on
     *  its recommended one. */
    const pickBrand = (next: string) => {
        setBrand(next);
        // A make found by a word only one of its ways in has - "hue" under
        // Philips - opens on that way in rather than on the make's usual one.
        const words = folded(query).split(/\s+/).filter(Boolean);
        const recommended = registry.recommendedConnection(next);
        const named = registry.connectionsOfBrand(next).filter((way) => {
            if (way.unavailable || words.length === 0) return false;
            const own = folded(
                [way.label, registry.connectionWords(t, way).label, ...(way.search ?? [])].join(" ")
            );
            return words.every((word) => own.includes(word));
        });
        const opened =
            named.length === 0 || named.some((way) => way.id === recommended?.id)
                ? recommended
                : named[0];
        setChosen(opened?.id ?? "");
        setFields({});
        setMacKeys([]);
        setError("");
        setPairing(null);
        setFileStep(null);
    };

    const pickConnection = (next: string) => {
        setChosen(next);
        setFields({});
        setMacKeys([]);
        setError("");
        setPairing(null);
        setFileStep(null);
    };

    /** The address field a unit found on the network fills in. */
    const addressField = connection?.fields.find((field) => field.address === true) ?? null;

    /** A unit picked from those found: its MAC where it gave one, so it is
     *  followed when the router moves it, else where it is now. */
    const pickUnit = (unit: DiscoveredUnit) => {
        if (!addressField) return;
        const key = addressField.key;
        setFields((current) => ({ ...current, [key]: unit.mac ?? unit.address }));
        setMacKeys((current) =>
            unit.mac
                ? current.includes(key)
                    ? current
                    : [...current, key]
                : current.filter((entry) => entry !== key)
        );
        if (!label.trim() && unit.name) setLabel(unit.name.slice(0, 60));
        setError("");
    };

    /** Begin an attempt at pairing - or a fresh one, when the last ran out. */
    const startPairing = async () => {
        if (!connection || !complete || saving) return;
        setSaving(true);
        setError("");
        const result = await act(
            () => actions.startDevicePairingAction({ connection: connection.id, label, fields }),
            setError
        );
        setSaving(false);
        if (!result) return;
        if (result.error || !result.state) {
            setError(result.error ?? "");
            return;
        }
        setExpired(false);
        setCode("");
        setFileStep(null);
        setChosenFile(null);
        const email = (fields.email ?? "").trim().toLowerCase();
        if (connection.pairing?.kind === "code" && email) {
            setTriedEmails((current) =>
                current.includes(email) ? current : [...current, email].slice(-5)
            );
        }
        setPairing({ state: result.state, qr: result.qr });
    };

    /** What a poll that sent something answered: a refusal stays on the step
     *  it came from, a file step is drawn, and a connection closes the dialog -
     *  after naming any model it cannot fully operate yet. */
    const settle = (result: PollAnswer) => {
        if (result.error) {
            setError(result.error);
            return;
        }
        if (result.next) {
            setFileStep(result.next);
            setChosenFile(null);
            return;
        }
        if (result.waiting) return;
        setPairing(null);
        setFileStep(null);
        setChosenFile(null);
        setExpired(false);
        setCode("");
        setFields({});
        setLabel("");
        const connected = { devices: result.devices ?? [], accounts: result.accounts ?? [] };
        if ((result.unsupported && result.unsupported.length > 0) || result.foundIn) {
            setFinished({
                result: connected,
                unsupported: result.unsupported ?? [],
                foundIn: result.foundIn
            });
            return;
        }
        onConnected(connected);
    };

    /** Poll once with a state, for a step that sends something. */
    const pollWith = async (state: Record<string, string>) => {
        if (!connection) return;
        const result = await act(
            () =>
                actions.pollDevicePairingAction({
                    connection: connection.id,
                    label,
                    fields,
                    state,
                    accountId: reconnect?.id
                }),
            setError
        );
        if (result) settle(result);
    };

    const fileSpec = connection?.pairing?.file;
    const fileWords = said?.pairingFile;
    /** Why a chosen file cannot be sent, before it is: not an app file, or
     *  larger than the step takes. */
    const fileIssue =
        chosenFile && fileSpec
            ? !fileSpec.accept
                  .split(",")
                  .some((ending) => chosenFile.name.toLowerCase().endsWith(ending.trim()))
                ? t("connect.pair.fileType", { accept: fileSpec.accept.replace(/,/g, ", ") })
                : chosenFile.size > fileSpec.maxBytes
                  ? t("connect.pair.fileLarge")
                  : ""
            : "";

    /** Upload the chosen file, then ask again with what reading it gave. */
    const sendFile = async () => {
        if (!connection || !fileStep || !chosenFile || fileIssue || saving) return;
        setSaving(true);
        setError("");
        const uploaded = await uploadPairingFile(connection.id, chosenFile);
        if (!uploaded.state) {
            setSaving(false);
            setError(uploaded.error || t("connect.pair.fileFailed"));
            return;
        }
        await pollWith({ ...fileStep.state, ...uploaded.state });
        setSaving(false);
    };

    /** The make's own connection over this network, which the units a cloud
     *  sign-in found here are connected through instead of the file. */
    const localConnection = connection
        ? (registry
              .connectionsOfBrand(connection.brand)
              .find(
                  (entry) =>
                      entry.discovery === true &&
                      entry.id !== connection.id &&
                      entry.kinds.some((kind) => connection.kinds.includes(kind))
              ) ?? null)
        : null;

    /** Leave the file step for the local connection, with the unit picked
     *  already filled in: its MAC where it gave one, so it is followed when
     *  the router moves it. */
    const connectLocally = (unit: DiscoveredUnit) => {
        if (!localConnection || reconnect) return;
        const field = localConnection.fields.find((entry) => entry.address === true) ?? null;
        setChosen(localConnection.id);
        setFields(field ? { [field.key]: unit.mac ?? unit.address } : {});
        setMacKeys(field && unit.mac ? [field.key] : []);
        setLabel(unit.name.slice(0, 60));
        setError("");
        setPairing(null);
        setFileStep(null);
        setChosenFile(null);
    };

    /** Finish with what was found before the file step. */
    const skipFile = async () => {
        if (!fileStep || saving) return;
        setSaving(true);
        setError("");
        await pollWith({ ...fileStep.state, skip: "1" });
        setSaving(false);
    };

    /** Send the emailed code. A wrong one leaves the box where it is, saying why,
     *  so it can be typed again or a new one asked for. */
    const sendCode = async (entered: string = code) => {
        const typed = entered.replace(/\s+/g, "");
        if (!connection || !pairing || !typed || saving || expired) return;
        setSaving(true);
        setError("");
        const result = await act(
            () =>
                actions.pollDevicePairingAction({
                    connection: connection.id,
                    label,
                    fields,
                    state: { ...pairing.state, code: typed, tried: triedEmails.join(",") },
                    accountId: reconnect?.id
                }),
            setError
        );
        setSaving(false);
        if (!result) return;
        settle(result);
    };

    const submit = async () => {
        if (!connection || !complete || saving) return;
        setSaving(true);
        setError("");
        const payload = { connection: connection.id, label, fields };
        const result = await act(
            () =>
                reconnect
                    ? actions.reconnectDeviceAccountAction(reconnect.id, payload)
                    : actions.connectDeviceAccountAction(payload),
            setError
        );
        setSaving(false);
        if (!result) return;
        if (result.error) {
            setError(result.error);
            return;
        }
        setFields({});
        setLabel("");
        onConnected({ devices: result.devices ?? [], accounts: result.accounts ?? [] });
    };

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (next) return;
                // Closed on the notice: the account is connected all the same,
                // so the screen behind is told, not left without it.
                if (finished) {
                    const done = finished.result;
                    setFinished(null);
                    onConnected(done);
                    return;
                }
                cancel();
            }}
        >
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>
                        {reconnect
                            ? t("connect.reconnectTitle", { name: reconnect.label })
                            : t("connect.title")}
                    </DialogTitle>
                    <DialogDescription>
                        {reconnect ? t("connect.reconnectIntro") : t("connect.intro")}
                    </DialogDescription>
                </DialogHeader>

                {finished ? (
                    <>
                        <div role="status" className="flex flex-col gap-2">
                            {finished.foundIn && connection && (
                                <p className="text-sm text-muted-foreground">
                                    {registry.foundInWords(t, connection, finished.foundIn)}
                                </p>
                            )}
                            {finished.unsupported.length > 0 && (
                                <p className="text-sm text-muted-foreground">
                                    {t("connect.unsupported", {
                                        models: finished.unsupported.join(", "),
                                        count: finished.unsupported.length
                                    })}
                                </p>
                            )}
                        </div>
                        <DialogFooter>
                            <Button
                                onClick={() => {
                                    const done = finished.result;
                                    setFinished(null);
                                    onConnected(done);
                                }}
                            >
                                {t("connect.done")}
                            </Button>
                        </DialogFooter>
                    </>
                ) : (
                    <>
                        <div className="flex flex-col gap-4">
                            {choosing && (
                                <div className="flex flex-col gap-2">
                                    <SearchField
                                        autoFocus
                                        value={query}
                                        placeholder={t("connect.search")}
                                        aria-label={t("connect.search")}
                                        onChange={(event) => setQuery(event.target.value)}
                                        onKeyDown={(event) => {
                                            if (event.key !== "Enter" || !shown[0]) return;
                                            event.preventDefault();
                                            pickBrand(shown[0].brand);
                                        }}
                                    />
                                    <CatalogList
                                        label={t("connect.make")}
                                        className="max-h-[min(24rem,55vh)]"
                                        entries={shownEntries}
                                        onPick={pickBrand}
                                        empty={t("connect.noMatch", { query: query.trim() })}
                                    />
                                </div>
                            )}

                            {!reconnect && !pairing && picked && (
                                <CatalogPicked
                                    logo={
                                        <IntegrationLogo
                                            slug={picked.logo}
                                            className="size-6 w-8 shrink-0 object-contain"
                                        />
                                    }
                                    title={brandWords(picked.brand, t)}
                                    lines={[kindsOf(picked, t), knownAs(picked, t)].filter(Boolean)}
                                    action={
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => pickBrand("")}
                                        >
                                            {t("connect.change")}
                                        </Button>
                                    }
                                />
                            )}
                            {!reconnect && !pairing && ofBrand.length > 1 && (
                                <div className="flex flex-col gap-1.5">
                                    <span className="text-xs text-muted-foreground">
                                        {t("connect.how")}
                                    </span>
                                    <div className="flex flex-col gap-2">
                                        {ofBrand.map((entry) => (
                                            <ChoiceCard
                                                key={entry.id}
                                                onSelect={() => pickConnection(entry.id)}
                                                selected={entry.id === chosen}
                                                logo={
                                                    <IntegrationLogo
                                                        slug={entry.logo}
                                                        className="size-4 w-6 shrink-0 object-contain"
                                                    />
                                                }
                                                title={registry.connectionWords(t, entry).label}
                                                badges={
                                                    <>
                                                        {entry.unavailable && (
                                                            <Badge className="border-border bg-muted text-muted-foreground">
                                                                {t("connect.unavailable")}
                                                            </Badge>
                                                        )}
                                                        {entry.recommended === true && (
                                                            <Badge className="border-accent/30 bg-accent/10 text-accent">
                                                                {t("connect.recommended")}
                                                            </Badge>
                                                        )}
                                                        {entry.advanced === true && (
                                                            <Badge className="border-border bg-muted text-muted-foreground">
                                                                {t("connect.advanced")}
                                                            </Badge>
                                                        )}
                                                    </>
                                                }
                                                summary={`${registry.connectionWords(t, entry).reach} - ${registry.connectionWords(t, entry).summary}`}
                                            />
                                        ))}
                                    </div>
                                </div>
                            )}

                            {connection && !pairing && (
                                <div className="flex flex-col gap-1 rounded-lg border border-border bg-muted/40 px-3 py-2">
                                    <span className="flex items-center gap-2 text-xs font-medium">
                                        <IntegrationLogo
                                            slug={connection.logo}
                                            className="size-4 w-6 shrink-0 object-contain"
                                        />
                                        {said?.label} - {said?.reach}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {said?.summary}
                                    </span>
                                    {said?.note && (
                                        <span className="text-xs text-foreground-subtle">
                                            {said.note}
                                        </span>
                                    )}
                                    {said?.unavailable && (
                                        <span className="text-xs text-foreground" role="note">
                                            {said.unavailable}
                                        </span>
                                    )}
                                </div>
                            )}

                            {!pairing && said && said.steps.length > 0 && (
                                <ol className="flex list-decimal flex-col gap-1 ps-4 text-xs text-muted-foreground">
                                    {said.steps.map((step, index) => (
                                        <li key={step}>
                                            {index === 0 &&
                                            said.link &&
                                            step.includes(said.link.label) ? (
                                                <>
                                                    {step.split(said.link.label)[0]}
                                                    <Link
                                                        href={said.link.href}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="inline-flex items-center gap-1 text-foreground underline"
                                                    >
                                                        {said.link.label}
                                                        <ExternalLink className="size-3" />
                                                    </Link>
                                                    {step.split(said.link.label)[1]}
                                                </>
                                            ) : (
                                                step
                                            )}
                                        </li>
                                    ))}
                                </ol>
                            )}

                            {/* A link no step names (its label is not in the
                                first step's words) is still offered, as a
                                button under the steps: otherwise the page the
                                steps send the person to is nowhere to be found. */}
                            {!pairing &&
                                said?.link &&
                                !said.steps[0]?.includes(said.link.label) && (
                                    <Button
                                        asChild
                                        variant="outline"
                                        size="sm"
                                        className="self-start"
                                    >
                                        <Link
                                            href={said.link.href}
                                            target="_blank"
                                            rel="noreferrer"
                                        >
                                            {said.link.label}
                                            <ExternalLink className="size-3.5 shrink-0" />
                                        </Link>
                                    </Button>
                                )}

                            {pairing && !fileStep && connection?.pairing?.kind === "code" && (
                                <div className="flex flex-col gap-3">
                                    {said?.pairingPrompt && (
                                        <p className="text-xs text-muted-foreground">
                                            {said.pairingPrompt}
                                        </p>
                                    )}
                                    <label className="flex flex-col gap-1.5">
                                        <span className="text-xs text-muted-foreground">
                                            {t(
                                                connection.pairing.screenCode
                                                    ? "connect.pair.screenCode"
                                                    : "connect.pair.codeField"
                                            )}
                                            <span className="text-danger"> *</span>
                                        </span>
                                        {connection.pairing.screenCode ? (
                                            <CodeInput
                                                length={connection.pairing.screenCode.length}
                                                alphabet={connection.pairing.screenCode.alphabet}
                                                value={code}
                                                disabled={expired}
                                                aria-label={t("connect.pair.screenCode")}
                                                onValueChange={(next) => {
                                                    setCode(next);
                                                    if (
                                                        justCompleted(
                                                            code,
                                                            next,
                                                            connection.pairing?.screenCode?.length
                                                        )
                                                    )
                                                        void sendCode(next);
                                                }}
                                                onKeyDown={(event) => {
                                                    if (event.key === "Enter") void sendCode();
                                                }}
                                            />
                                        ) : (
                                            <Input
                                                value={code}
                                                maxLength={32}
                                                spellCheck={false}
                                                autoComplete="one-time-code"
                                                autoFocus
                                                disabled={expired}
                                                onChange={(event) => setCode(event.target.value)}
                                                onKeyDown={(event) => {
                                                    if (event.key === "Enter") void sendCode();
                                                }}
                                                aria-label={t("connect.pair.codeField")}
                                            />
                                        )}
                                    </label>
                                    {expired && (
                                        <p className="text-xs text-muted-foreground">
                                            {t("connect.pair.codeExpired")}
                                        </p>
                                    )}
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        className="self-start"
                                        onClick={() => void startPairing()}
                                        disabled={saving}
                                    >
                                        <RefreshCw className="size-4" />
                                        {t(
                                            connection.pairing.screenCode
                                                ? "connect.pair.screenResend"
                                                : "connect.pair.resend"
                                        )}
                                    </Button>
                                </div>
                            )}

                            {pairing && fileStep && fileSpec && fileWords && (
                                <div className="flex flex-col gap-3">
                                    {fileStep.local && fileStep.local.length > 0 && (
                                        <div className="flex flex-col gap-2">
                                            <p className="text-sm font-medium">
                                                {fileWords.local.title}
                                            </p>
                                            <p className="text-xs text-muted-foreground">
                                                {reconnect || !localConnection
                                                    ? fileWords.local.reconnect
                                                    : fileWords.local.why}
                                            </p>
                                            <ul className="flex flex-col gap-1.5">
                                                {fileStep.local.map((unit) => (
                                                    <li
                                                        key={unit.address}
                                                        className="flex min-w-0 items-center gap-2 rounded-md bg-muted/50 px-3 py-2"
                                                    >
                                                        <span className="flex min-w-0 flex-1 flex-col">
                                                            <span
                                                                className="truncate text-sm"
                                                                title={unit.name || unit.model}
                                                            >
                                                                {unit.name || unit.model}
                                                            </span>
                                                            <span
                                                                className="truncate text-xs text-muted-foreground"
                                                                title={[
                                                                    unit.model,
                                                                    unit.mac ?? unit.address
                                                                ]
                                                                    .filter(Boolean)
                                                                    .join(" - ")}
                                                            >
                                                                {[
                                                                    unit.model,
                                                                    unit.mac ?? unit.address
                                                                ]
                                                                    .filter(Boolean)
                                                                    .join(" - ")}
                                                            </span>
                                                        </span>
                                                        {!reconnect && localConnection && (
                                                            <Button
                                                                size="sm"
                                                                className="shrink-0"
                                                                disabled={saving}
                                                                onClick={() => connectLocally(unit)}
                                                            >
                                                                {fileWords.local.use}
                                                            </Button>
                                                        )}
                                                    </li>
                                                ))}
                                            </ul>
                                            <p className="pt-1 text-xs font-medium text-muted-foreground">
                                                {fileWords.local.notListed}
                                            </p>
                                        </div>
                                    )}
                                    <p className="text-sm font-medium">{fileWords.title}</p>
                                    {fileStep.lookups &&
                                        fileStep.lookups.length > 0 &&
                                        connection && (
                                            <div className="flex flex-col gap-1">
                                                <p className="text-xs text-muted-foreground">
                                                    {fileWords.tried}
                                                </p>
                                                <ul
                                                    className="flex flex-col gap-0.5"
                                                    aria-label={fileWords.tried}
                                                >
                                                    {fileStep.lookups.map((lookup, index) => {
                                                        const words = registry.lookupWords(
                                                            t,
                                                            connection,
                                                            lookup
                                                        );
                                                        return (
                                                            <li
                                                                key={`${lookup.where}-${lookup.region ?? ""}-${index}`}
                                                                className="flex min-w-0 flex-wrap gap-x-1.5 text-xs"
                                                            >
                                                                <span className="min-w-0 text-foreground">
                                                                    {words.place}:
                                                                </span>
                                                                <span
                                                                    className={cn(
                                                                        "min-w-0 break-words",
                                                                        words.failed
                                                                            ? "text-danger"
                                                                            : "text-muted-foreground"
                                                                    )}
                                                                >
                                                                    {words.result}
                                                                </span>
                                                            </li>
                                                        );
                                                    })}
                                                </ul>
                                            </div>
                                        )}
                                    {!fileStep.lookups?.length && fileStep.summary && (
                                        // A server that sends only the summary line still
                                        // says where it looked.
                                        <p className="text-xs text-muted-foreground">
                                            {fileWords.tried}: {fileStep.summary}
                                        </p>
                                    )}
                                    <p className="text-xs text-muted-foreground">
                                        {fileWords.why(fileStep.summary, fileStep.asked)}
                                    </p>
                                    {fileStep.asked?.homeIdBroken && fileWords.homeid && (
                                        <p className="text-xs text-muted-foreground">
                                            {fileWords.homeid}
                                        </p>
                                    )}
                                    <div className="flex flex-col gap-1.5">
                                        <span className="text-xs text-muted-foreground">
                                            {fileWords.field}
                                            <span className="text-danger"> *</span>
                                        </span>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            disabled={saving}
                                            aria-label={
                                                chosenFile
                                                    ? `${fileWords.field}: ${chosenFile.name}`
                                                    : fileWords.field
                                            }
                                            title={chosenFile?.name}
                                            className="min-w-0 max-w-full self-start"
                                            onClick={() =>
                                                void chooseFiles({
                                                    accept: fileSpec.accept,
                                                    onFailed: setError
                                                }).then(([file]) => {
                                                    if (!file) return;
                                                    setError("");
                                                    setChosenFile(file);
                                                })
                                            }
                                        >
                                            <span className="min-w-0 truncate">
                                                {chosenFile
                                                    ? chosenFile.name
                                                    : t("connections.chooseFile")}
                                            </span>
                                        </Button>
                                        {chooser}
                                    </div>
                                    {fileIssue && (
                                        <span className="text-xs text-danger">{fileIssue}</span>
                                    )}
                                    <p className="text-xs text-foreground-subtle">
                                        {fileWords.link &&
                                        fileWords.where.includes(fileWords.link) ? (
                                            <>
                                                {fileWords.where.split(fileWords.link)[0]}
                                                <Link
                                                    href={fileSpec.href}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="inline-flex items-center gap-1 text-foreground underline"
                                                >
                                                    {fileWords.link}
                                                    <ExternalLink className="size-3 shrink-0" />
                                                </Link>
                                                {fileWords.where.split(fileWords.link)[1]}
                                            </>
                                        ) : (
                                            fileWords.where
                                        )}
                                    </p>
                                    {saving && (
                                        <p
                                            className="flex items-center gap-2 text-xs text-foreground-subtle"
                                            aria-live="polite"
                                        >
                                            <Loader2 className="size-3.5 shrink-0 animate-spin" />
                                            {t("connect.pair.fileReading")}
                                        </p>
                                    )}
                                </div>
                            )}

                            {pairing &&
                                connection?.pairing &&
                                connection.pairing.kind !== "code" && (
                                    <div className="flex flex-col items-center gap-3 text-center">
                                        {connection.pairing.kind === "qr" && pairing.qr && (
                                            <div
                                                role="img"
                                                aria-label={t("connect.pair.codeLabel")}
                                                className="relative rounded-lg bg-white p-3"
                                            >
                                                <QRCodeSVG
                                                    value={pairing.qr}
                                                    size={168}
                                                    level="Q"
                                                    bgColor="#ffffff"
                                                    fgColor="#000000"
                                                />
                                                {expired && (
                                                    <div className="absolute inset-0 grid place-items-center rounded-lg bg-background/90 p-2">
                                                        <p className="text-xs text-muted-foreground">
                                                            {t("connect.pair.expired")}
                                                        </p>
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                        {said?.pairingPrompt && (
                                            <p className="max-w-sm text-xs text-muted-foreground">
                                                {said.pairingPrompt}
                                            </p>
                                        )}
                                        {confirming ? (
                                            <p
                                                className="flex items-center gap-2 text-xs text-foreground-subtle"
                                                aria-live="polite"
                                            >
                                                <Loader2 className="size-3.5 animate-spin" />
                                                {t("connect.pair.confirming")}
                                            </p>
                                        ) : expired ? (
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                onClick={() => void startPairing()}
                                                disabled={saving}
                                            >
                                                {saving ? (
                                                    <Loader2 className="size-4 animate-spin" />
                                                ) : (
                                                    <RefreshCw className="size-4" />
                                                )}
                                                {t("connect.pair.newCode")}
                                            </Button>
                                        ) : (
                                            <p
                                                className="flex items-center gap-2 text-xs text-foreground-subtle"
                                                aria-live="polite"
                                            >
                                                <Loader2 className="size-3.5 animate-spin" />
                                                {connection.pairing.kind === "qr"
                                                    ? t("connect.pair.waiting")
                                                    : t("connect.pair.waitingPress")}
                                            </p>
                                        )}
                                    </div>
                                )}

                            {!pairing && connection?.discovery === true && addressField && (
                                <FoundUnits
                                    key={connection.id}
                                    connection={connection.id}
                                    picked={fields[addressField.key] ?? ""}
                                    onPick={pickUnit}
                                />
                            )}

                            {!pairing &&
                                connection &&
                                connection.fields.map((field) => (
                                    <Field
                                        key={`${connection.id}:${field.key}`}
                                        connection={connection}
                                        field={field}
                                        value={fields[field.key] ?? ""}
                                        onChange={(value) =>
                                            setFields((current) => ({
                                                ...current,
                                                [field.key]: value
                                            }))
                                        }
                                        asMac={macKeys.includes(field.key)}
                                        onMacChange={(asMac) =>
                                            setMacKeys((current) => [
                                                ...current.filter((key) => key !== field.key),
                                                ...(asMac ? [field.key] : [])
                                            ])
                                        }
                                    />
                                ))}

                            {!pairing && connection?.id === "lg-thinq" && (
                                <LgSpeakers accounts={accounts} onAdded={onAdded} />
                            )}

                            {!pairing &&
                                !choosing &&
                                !connection?.unavailable &&
                                !connection?.camera && (
                                    <label className="flex flex-col gap-1.5">
                                        <span className="text-xs text-muted-foreground">
                                            {t("connect.label")}{" "}
                                            <span className="text-foreground-subtle">
                                                {t("deviceDialog.optional")}
                                            </span>
                                        </span>
                                        <Input
                                            value={label}
                                            maxLength={60}
                                            placeholder={
                                                reconnect?.label ??
                                                (connection ? brandWords(connection.brand, t) : "")
                                            }
                                            onChange={(event) => setLabel(event.target.value)}
                                            aria-label={t("connect.label")}
                                        />
                                    </label>
                                )}

                            {error && (
                                <p
                                    role="alert"
                                    className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                                >
                                    {error}
                                </p>
                            )}
                        </div>

                        <DialogFooter>
                            <Button variant="ghost" onClick={cancel}>
                                {t("common.cancel")}
                            </Button>
                            {pairing ? (
                                <>
                                    <Button
                                        variant="outline"
                                        onClick={() => {
                                            setPairing(null);
                                            setFileStep(null);
                                            setChosenFile(null);
                                        }}
                                        disabled={saving}
                                    >
                                        {t("connect.pair.back")}
                                    </Button>
                                    {fileStep && fileStep.skippable && fileWords?.skip && (
                                        <Button
                                            variant="outline"
                                            onClick={() => void skipFile()}
                                            disabled={saving}
                                        >
                                            {fileWords.skip}
                                        </Button>
                                    )}
                                    {fileStep && (
                                        <Button
                                            onClick={() => void sendFile()}
                                            disabled={!chosenFile || Boolean(fileIssue) || saving}
                                            aria-disabled={
                                                !chosenFile || Boolean(fileIssue) || saving
                                            }
                                        >
                                            {saving ? (
                                                <Loader2 className="size-4 animate-spin" />
                                            ) : (
                                                <Upload className="size-4" />
                                            )}
                                            {saving
                                                ? t("connect.checking")
                                                : t("connect.pair.fileSend")}
                                        </Button>
                                    )}
                                    {!fileStep && connection?.pairing?.kind === "code" && (
                                        <Button
                                            onClick={() => void sendCode()}
                                            disabled={!code.trim() || saving || expired}
                                            aria-disabled={!code.trim() || saving || expired}
                                        >
                                            {saving && <Loader2 className="size-4 animate-spin" />}
                                            {saving ? t("connect.checking") : t("connect.connect")}
                                        </Button>
                                    )}
                                </>
                            ) : choosing || connection?.unavailable ? null : connection?.camera ? (
                                // A camera is added on the cameras screen, whose
                                // form this opens on the make's profile.
                                <Button asChild>
                                    <Link
                                        href={`/places/cameras?add=${encodeURIComponent(connection.camera)}`}
                                        onClick={onClose}
                                    >
                                        {t("connect.addCamera")}
                                    </Link>
                                </Button>
                            ) : (
                                <Button
                                    onClick={() =>
                                        void (connection?.pairing ? startPairing() : submit())
                                    }
                                    disabled={!complete || saving}
                                    aria-disabled={!complete || saving}
                                >
                                    {saving && <Loader2 className="size-4 animate-spin" />}
                                    {saving
                                        ? t("connect.checking")
                                        : connection?.pairing
                                          ? connection.pairing.kind === "qr"
                                              ? t("connect.pair.showCode")
                                              : connection.pairing.kind === "code"
                                                ? t(
                                                      connection.pairing.screenCode
                                                          ? "connect.pair.screenShow"
                                                          : "connect.pair.getCode"
                                                  )
                                                : t("connect.pair.start")
                                          : t("connect.connect")}
                                </Button>
                            )}
                        </DialogFooter>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}
