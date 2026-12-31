"use client";

/**
 * The default way to make a home automation: "When", "Only if" and "Do" cards
 * over the same graph the canvas draws (`simple-automation`), and a starter for
 * each common case. A graph that says more than these cards can show is handed
 * back to the editor (`onUnsupported`) and left exactly as it is.
 */

import * as actions from "./actions";
import * as fields from "./flow-fields";
import { usePlacesT } from "../use-places-t";
import { hostUi } from "@polaris/app-host/client";
import * as kinds from "../../lib/device-kinds";
import * as auto from "../../lib/automation-kinds";
import * as words from "../../lib/automation-words";
import * as nodes from "../../lib/automation-nodes";
import { listScenesAction } from "../scenes/actions";
import type { RoomView } from "../../lib/room-kinds";
import * as simple from "../../lib/simple-automation";
import * as summary from "../../lib/automation-summary";
import type { DeviceView } from "../../lib/device-kinds";
import { SimpleDevicePicker } from "./simple-device-picker";
import type { AutomationGraph, GraphNode } from "@polaris/core";
import { DevicesProvider, useKnownDevices } from "./device-select";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { referencedDeviceIds } from "../../lib/automation-device-filters";
import { cn, Button, Input, Select, Skeleton, Textarea } from "@polaris/ui";
import {
    Bell,
    Clock,
    Lightbulb,
    Play,
    RefreshCw,
    Sunset,
    Thermometer,
    Trash2,
    Zap,
    type LucideIcon
} from "lucide-react";

const { runAction } = hostUi.runAction;

export interface SimpleBuilderProps {
    readonly graph: AutomationGraph;
    readonly setGraph: (graph: AutomationGraph) => void;
    readonly disabled?: boolean;
    /** The graph says more than these cards can show, because of this node. */
    readonly onUnsupported: (nodeId: string | null) => void;
    /** The first trigger was picked: an unnamed automation takes its name. */
    readonly onAdded?: (type: string) => void;
}

interface Listing {
    readonly placeId: string;
    readonly has: actions.DeviceAvailability;
    readonly rooms: RoomView[];
    readonly siblings: { id: string; name: string }[];
    readonly scenes: { id: string; name: string }[];
}

type WhenKind = "change" | "sensor" | "time" | "sun" | "manual";
type Starter = WhenKind | "sync";

const STARTERS: readonly [Starter, LucideIcon][] = [
    ["change", Lightbulb],
    ["sensor", Thermometer],
    ["time", Clock],
    ["sun", Sunset],
    ["sync", RefreshCw],
    ["manual", Play]
];

const ON_OFF: readonly auto.StepDeviceAction[] = ["turn-on", "turn-off"];

export function SimpleBuilder({
    graph,
    setGraph,
    disabled = false,
    onUnsupported,
    onAdded
}: SimpleBuilderProps) {
    const t = usePlacesT();
    const [listing, setListing] = useState<Listing | null>(null);
    const [error, setError] = useState("");
    /** A starter was picked: a fresh graph no longer means "show the gallery". */
    const [started, setStarted] = useState(false);
    const reading = useMemo(() => simple.readBlocks(graph), [graph]);
    const read = reading.read;
    const named = graph.nodes
        .map((node) => simple.configOf(node).placeId)
        .find((id): id is string => typeof id === "string" && id !== "");

    useEffect(() => {
        if (!read) onUnsupported(reading.blocker);
    }, [read === null]);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            const result = await runAction(
                () => actions.nodeContextAction(named ?? null),
                setError
            );
            if (cancelled || !result) return;
            if (!result.context) return setError(result.error ?? "");
            const context = result.context;
            const scenes = await runAction(() => listScenesAction(context.placeId), setError);
            if (cancelled) return;
            setListing({
                placeId: context.placeId,
                has: context.has,
                rooms: context.rooms ?? [],
                siblings: context.siblings,
                scenes: scenes?.data?.scenes ?? []
            });
        })();
        return () => {
            cancelled = true;
        };
    }, [named]);

    // The condition groups name devices too, so each node's block is walked.
    const referenced = useMemo(
        () => [...new Set(graph.nodes.flatMap((node) => referencedDeviceIds(node.config)))],
        [graph.nodes]
    );
    const known = useKnownDevices(listing?.placeId ?? "", referenced, listing?.has, setError);

    if (!read) return null;
    if (error && !listing)
        return (
            <p role="alert" className="text-sm text-danger">
                {error}
            </p>
        );
    if (!listing) return <Skeleton className="h-40 w-full" />;

    const placeId = named ?? listing.placeId;
    const byId = known.byId;
    const devices = [...byId.values()];
    const only = read.blocks.length === 1 && !read.finally.length ? read.blocks[0]! : null;
    const synced = only ? simple.syncedDevices(only) : null;
    const writeAll = (next: Partial<simple.SimpleBlocks>) =>
        setGraph(simple.writeBlocks(graph, { ...read, ...next }));
    const writeBlock = (at: number, next: Partial<simple.SimpleAutomation>) =>
        writeAll({
            blocks: read.blocks.map((block, index) =>
                index === at ? { ...block, ...next } : block
            )
        });
    const swap = (list: readonly GraphNode[], id: string, next: GraphNode | null) =>
        list.flatMap((node) => (node.id === id ? (next ? [next] : []) : [node]));
    const configured = (node: GraphNode, config: Record<string, unknown>): GraphNode => ({
        ...node,
        config
    });

    const newTrigger = (kind: WhenKind): GraphNode => {
        if (kind === "manual") return simple.newNode(simple.MANUAL_TYPE, {});
        const block = kind === "sensor" ? "change" : kind;
        const config: Record<string, unknown> =
            block === "change"
                ? {
                      kind: "change",
                      deviceId: "",
                      attribute: kind === "sensor" ? "reading" : "state",
                      from: "",
                      to: ""
                  }
                : (({ id: _id, ...rest }) => rest)(auto.blankTrigger(block));
        return simple.newNode(nodes.triggerNodeType(block), { ...config, placeId });
    };

    const start = (kind: Starter) => {
        setStarted(true);
        const next =
            kind === "sync"
                ? simple.syncAutomation(placeId, [])
                : { triggers: [newTrigger(kind)], check: null, steps: [], parallel: false };
        writeAll({ blocks: [next] });
        onAdded?.(next.triggers[0]!.type);
    };

    if (simple.isFresh(graph) && !started && !disabled) {
        return (
            <section className="flex flex-col gap-3">
                <h2 className="text-sm font-semibold">{t("automations.simple.startTitle")}</h2>
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {STARTERS.map(([kind, Icon]) => (
                        <li key={kind}>
                            <button
                                type="button"
                                onClick={() => start(kind)}
                                className="flex h-full w-full min-w-0 items-start gap-3 rounded-lg border border-border p-3 text-start hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <Icon className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
                                <span className="flex min-w-0 flex-col">
                                    <span className="text-sm font-medium">
                                        {t(`automations.simple.starters.${kind}.title`)}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {t(`automations.simple.starters.${kind}.hint`)}
                                    </span>
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            </section>
        );
    }

    const shared = { rooms: listing.rooms, disabled };

    const body =
        synced !== null ? (
            <Card title={t("automations.simple.syncTitle")}>
                <SimpleDevicePicker
                    {...shared}
                    ids={synced}
                    filter="mirrorable"
                    max={auto.LIMITS.targets}
                    onChange={(ids) =>
                        writeAll({ blocks: [simple.syncAutomation(placeId, ids, only!)] })
                    }
                />
                <p className="text-xs text-muted-foreground">
                    {synced.length < 2
                        ? t("automations.simple.syncPickTwo")
                        : t("automations.simple.syncHint")}
                </p>
            </Card>
        ) : (
            <>
                {read.blocks.map((block, at) => {
                    const setTrigger = (id: string, next: GraphNode | null) =>
                        writeBlock(at, { triggers: swap(block.triggers, id, next) });
                    const setStep = (id: string, next: GraphNode | null) =>
                        writeBlock(at, { steps: swap(block.steps, id, next) });
                    return (
                        <div
                            key={block.triggers[0]?.id ?? block.steps[0]?.id ?? at}
                            className={cn(
                                "flex min-w-0 flex-col gap-3",
                                at > 0 && "border-t border-border pt-4"
                            )}
                        >
                            <Card title={t("automations.simple.when")}>
                                {block.triggers.map((node, row) => (
                                    <Row
                                        key={node.id}
                                        divide={row > 0}
                                        label={row > 0 ? t("automations.simple.or") : undefined}
                                        disabled={disabled}
                                        onRemove={() => setTrigger(node.id, null)}
                                    >
                                        <TriggerRow
                                            {...shared}
                                            node={node}
                                            byId={byId}
                                            onChange={(next) => setTrigger(node.id, next)}
                                            setConfig={(config) =>
                                                setTrigger(node.id, configured(node, config))
                                            }
                                        />
                                    </Row>
                                ))}
                                {!disabled && block.triggers.length < auto.LIMITS.triggers ? (
                                    <div className="flex flex-wrap gap-2">
                                        {(["change", "sensor", "time", "sun", "manual"] as const)
                                            .filter(
                                                (kind) =>
                                                    kind !== "manual" ||
                                                    !block.triggers.some(
                                                        (node) => node.type === simple.MANUAL_TYPE
                                                    )
                                            )
                                            .map((kind) => (
                                                <Button
                                                    key={kind}
                                                    type="button"
                                                    size="sm"
                                                    variant={
                                                        block.triggers.length ? "ghost" : "outline"
                                                    }
                                                    onClick={() => {
                                                        const node = newTrigger(kind);
                                                        writeBlock(at, {
                                                            triggers: [...block.triggers, node]
                                                        });
                                                        if (!block.triggers.length)
                                                            onAdded?.(node.type);
                                                    }}
                                                >
                                                    +{" "}
                                                    {t(`automations.simple.starters.${kind}.title`)}
                                                </Button>
                                            ))}
                                    </div>
                                ) : null}
                            </Card>
                            <OnlyIf
                                {...shared}
                                check={block.check}
                                placeId={placeId}
                                byId={byId}
                                onChange={(check) => writeBlock(at, { check })}
                            />
                            <Card title={t("automations.simple.do")}>
                                {block.steps.map((node, row) => (
                                    <Row
                                        key={node.id}
                                        divide={row > 0}
                                        label={
                                            row > 0 && !block.parallel
                                                ? t("automations.simple.then")
                                                : undefined
                                        }
                                        disabled={disabled}
                                        onRemove={() => setStep(node.id, null)}
                                    >
                                        <StepRow
                                            {...shared}
                                            node={node}
                                            byId={byId}
                                            listing={listing}
                                            setConfig={(config) =>
                                                setStep(node.id, configured(node, config))
                                            }
                                        />
                                    </Row>
                                ))}
                                {!disabled && block.steps.length < auto.LIMITS.steps ? (
                                    <div className="flex flex-wrap gap-2">
                                        {(
                                            [
                                                ["device", Zap, { do: "turn-on", deviceId: "" }],
                                                ["notify", Bell, { message: "" }],
                                                ...(listing.scenes.length
                                                    ? ([
                                                          ["run", Play, { automationId: "" }]
                                                      ] as const)
                                                    : [])
                                            ] as const
                                        ).map(([kind, Icon, blank]) => (
                                            <Button
                                                key={kind}
                                                type="button"
                                                size="sm"
                                                variant="outline"
                                                onClick={() =>
                                                    writeBlock(at, {
                                                        steps: [
                                                            ...block.steps,
                                                            simple.newNode(
                                                                nodes.stepNodeType(kind),
                                                                {
                                                                    ...blank,
                                                                    kind,
                                                                    placeId
                                                                }
                                                            )
                                                        ]
                                                    })
                                                }
                                            >
                                                <Icon aria-hidden="true" />
                                                {t(`automations.simple.add.${kind}`)}
                                            </Button>
                                        ))}
                                    </div>
                                ) : null}
                            </Card>
                        </div>
                    );
                })}
                {read.finally.length ? (
                    <Card title={t("automations.simple.finally")}>
                        {read.finally.map((node, row) => (
                            <Row
                                key={node.id}
                                divide={row > 0}
                                label={row > 0 ? t("automations.simple.then") : undefined}
                                disabled={disabled}
                                onRemove={() =>
                                    writeAll({ finally: swap(read.finally, node.id, null) })
                                }
                            >
                                <StepRow
                                    {...shared}
                                    node={node}
                                    byId={byId}
                                    listing={listing}
                                    setConfig={(config) =>
                                        writeAll({
                                            finally: swap(
                                                read.finally,
                                                node.id,
                                                configured(node, config)
                                            )
                                        })
                                    }
                                />
                            </Row>
                        ))}
                    </Card>
                ) : null}
            </>
        );

    const lookup = words.lookupOf(devices, listing.rooms, [], []);
    const nameOf = (id: string) =>
        [...listing.scenes, ...listing.siblings].find((one) => one.id === id)?.name;
    const sentences = read.blocks.flatMap((block) => {
        const said = block.triggers.flatMap((node) => {
            const trigger = { ...simple.configOf(node), id: node.id } as unknown as auto.Trigger;
            return node.type === simple.MANUAL_TYPE
                ? [t("automations.simple.starters.manual.title")]
                : [summary.triggerSummary(trigger, lookup, devices, t)];
        });
        const done = block.steps.map((node) =>
            summary.stepSummary(
                { ...simple.configOf(node), id: node.id } as unknown as auto.Step,
                lookup,
                nameOf,
                t
            )
        );
        return said.length && done.length
            ? [
                  t("automations.simple.sentence", {
                      when: said.join(", "),
                      then: done.join(", ")
                  })
              ]
            : [];
    });

    return (
        <fields.TargetPlaceProvider value={{ labels: [] }}>
            <DevicesProvider value={known}>
                <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3">
                    {synced === null && sentences.length ? (
                        <div aria-live="polite" className="break-words text-sm font-medium">
                            {sentences.map((sentence, at) => (
                                <p key={at}>{sentence}</p>
                            ))}
                        </div>
                    ) : null}
                    {body}
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                </div>
            </DevicesProvider>
        </fields.TargetPlaceProvider>
    );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section
            aria-label={title}
            className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4"
        >
            <h2 className="text-sm font-semibold">{title}</h2>
            {children}
        </section>
    );
}

function Row({
    children,
    divide,
    label,
    disabled,
    onRemove
}: {
    children: ReactNode;
    divide: boolean;
    label?: string;
    disabled: boolean;
    onRemove: () => void;
}) {
    const t = usePlacesT();
    return (
        <div
            className={cn(
                "flex min-w-0 items-start gap-2",
                divide && "border-t border-border pt-3"
            )}
        >
            <div className="flex min-w-0 flex-1 flex-col gap-2">
                {label ? <p className="text-xs text-muted-foreground">{label}</p> : null}
                {children}
            </div>
            {disabled ? null : (
                <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("automations.simple.remove")}
                    title={t("automations.simple.remove")}
                    onClick={onRemove}
                >
                    <Trash2 aria-hidden="true" />
                </Button>
            )}
        </div>
    );
}

interface Choice {
    readonly key: string;
    readonly label: string;
    readonly on: boolean;
    readonly pick: () => void;
}

/** States and actions as big toggles, one pressed at a time. */
function Tiles({
    label,
    choices,
    disabled
}: {
    label: string;
    choices: readonly Choice[];
    disabled?: boolean;
}) {
    return (
        <div role="group" aria-label={label} className="flex min-w-0 flex-wrap gap-2">
            {choices.map((choice) => (
                <button
                    key={choice.key}
                    type="button"
                    aria-pressed={choice.on}
                    disabled={disabled}
                    onClick={choice.pick}
                    className={cn(
                        "min-h-10 min-w-24 rounded-lg border px-4 py-2 text-sm font-medium transition-colors duration-fast disabled:opacity-50",
                        choice.on
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-field hover:border-border-strong"
                    )}
                >
                    {choice.label}
                </button>
            ))}
        </div>
    );
}

interface RowProps {
    readonly node: GraphNode;
    readonly byId: ReadonlyMap<string, DeviceView>;
    readonly rooms: readonly RoomView[];
    readonly disabled: boolean;
    readonly setConfig: (config: Record<string, unknown>) => void;
}

/** A number somebody typed, kept empty (not zero) while there is none. */
function Amount({
    label,
    value,
    disabled,
    onChange
}: {
    label: string;
    value: unknown;
    disabled: boolean;
    onChange: (value: number | undefined) => void;
}) {
    return (
        <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            <span>{label}</span>
            <Input
                type="number"
                className="w-28"
                disabled={disabled}
                value={typeof value === "number" && Number.isFinite(value) ? value : ""}
                onChange={(event) =>
                    onChange(event.target.value === "" ? undefined : Number(event.target.value))
                }
            />
        </label>
    );
}

/** The words a change can end on for this device, each with what it reads as. */
function outcomes(
    device: DeviceView | undefined,
    t: ReturnType<typeof usePlacesT>
): { attribute: auto.AutomationAttribute; word: string; label: string }[] {
    if (!device) return [];
    const of = (attribute: auto.AutomationAttribute, list: readonly string[]) =>
        list.map((word) => ({
            attribute,
            word,
            label:
                word === "on" || word === "off"
                    ? t(`automations.simple.turns.${word}`)
                    : attribute === "door"
                      ? t(`automations.simple.door.${word as "open" | "closed"}`)
                      : words.valueText(attribute, device.kind, word, t)
        }));
    const kind = device.kind;
    if (auto.watchedStates(kind).length === 0)
        return of("reading", auto.readingWordsFor(device.reading?.value ?? ""));
    const door = auto.attributesFor(kind).includes("door") ? of("door", auto.DOOR_WORDS) : [];
    return [...of("state", auto.watchedStates(kind)), ...door];
}

function TriggerRow({
    node,
    byId,
    rooms,
    disabled,
    setConfig,
    onChange
}: RowProps & { onChange: (node: GraphNode) => void }) {
    const t = usePlacesT();
    const config = simple.configOf(node);
    if (node.type === simple.MANUAL_TYPE)
        return <p className="text-sm">{t("automations.simple.starters.manual.hint")}</p>;
    if (node.type === nodes.triggerNodeType("time"))
        return (
            <div className="flex min-w-0 flex-col gap-2">
                <fields.ClockField
                    label={t("automations.simple.at")}
                    path={[]}
                    field="at"
                    value={String(config.at ?? "")}
                    disabled={disabled}
                    onChange={(at) => setConfig({ ...config, at })}
                />
                <fields.DaysPicker
                    path={[]}
                    days={(config.days ?? []) as number[]}
                    disabled={disabled}
                    onChange={(days) => setConfig({ ...config, days })}
                />
            </div>
        );
    if (node.type === nodes.triggerNodeType("sun"))
        return (
            <Tiles
                label={t("automations.simple.starters.sun.title")}
                disabled={disabled}
                choices={(["sunset", "sunrise"] as const).map((event) => ({
                    key: event,
                    label: t(`automations.simple.sun.${event}`),
                    on: config.event === event,
                    pick: () => setConfig({ ...config, event })
                }))}
            />
        );

    const ids = simple.devicesOf(config);
    const device = byId.get(ids[0] ?? "");
    const stays = node.type === nodes.triggerNodeType("stays");
    const threshold = node.type === nodes.triggerNodeType("threshold");
    const sensing = threshold || config.attribute === "reading";

    const pick = (next: string[], picked: DeviceView[]) => {
        const first = picked.find((one) => one.id === next[0]);
        if (!first || first.kind === device?.kind)
            return setConfig(simple.withDevices(config, next));
        // Another kind of device says other things, so what it becomes starts over.
        const offered = outcomes(first, t);
        const base = simple.withDevices({ placeId: config.placeId }, next);
        // A sensor that only reads a figure is watched crossing a line.
        if (offered.length === 0 && auto.measures(first.kind))
            return onChange({
                ...node,
                type: nodes.triggerNodeType("threshold"),
                config: { ...base, kind: "threshold", direction: "above" }
            });
        onChange({
            ...node,
            type: nodes.triggerNodeType("change"),
            config: {
                ...base,
                kind: "change",
                attribute: offered[0]?.attribute ?? "state",
                from: "",
                to: ""
            }
        });
    };

    const current = String((stays ? config.is : config.to) ?? "");
    const chooses = outcomes(device, t).map((outcome) => ({
        key: `${outcome.attribute}-${outcome.word}`,
        label: outcome.label,
        on: config.attribute === outcome.attribute && current === outcome.word,
        pick: () => {
            const { from: _from, ...rest } = config;
            setConfig(
                stays
                    ? { ...config, attribute: outcome.attribute, is: outcome.word }
                    : {
                          ...rest,
                          attribute: outcome.attribute,
                          from: "",
                          to: outcome.word
                      }
            );
        }
    }));
    if (!stays && device)
        chooses.push({
            key: "changes",
            label: t("automations.simple.changes"),
            on: current === "",
            pick: () => setConfig({ ...config, from: "", to: "" })
        });

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <SimpleDevicePicker
                ids={ids}
                onChange={pick}
                filter={sensing ? "sensor" : "watchable"}
                rooms={rooms}
                max={auto.LIMITS.targets}
                disabled={disabled}
            />
            {threshold ? (
                <>
                    <Tiles
                        label={t("automations.simple.when")}
                        disabled={disabled}
                        choices={(["above", "below"] as const).map((direction) => ({
                            key: direction,
                            label: t(`automations.simple.${direction}`),
                            on: config.direction === direction,
                            pick: () => setConfig({ ...config, direction })
                        }))}
                    />
                    <Amount
                        label={t("automations.simple.value")}
                        value={config.value}
                        disabled={disabled}
                        onChange={(value) => setConfig({ ...config, value })}
                    />
                </>
            ) : (
                <Tiles label={t("automations.simple.when")} disabled={disabled} choices={chooses} />
            )}
            {device && !threshold ? (
                <details open={stays || config.forMinutes !== undefined}>
                    <summary className="cursor-pointer text-xs text-muted-foreground">
                        {t("automations.simple.moreOptions")}
                    </summary>
                    <div className="pt-2">
                        <Amount
                            label={t("automations.simple.forMinutes")}
                            value={stays ? config.minutes : config.forMinutes}
                            disabled={disabled}
                            onChange={(minutes) =>
                                setConfig(
                                    stays
                                        ? { ...config, minutes }
                                        : { ...config, forMinutes: minutes }
                                )
                            }
                        />
                    </div>
                </details>
            ) : null}
        </div>
    );
}

function StepRow({
    node,
    byId,
    rooms,
    disabled,
    setConfig,
    listing
}: RowProps & { listing: Listing }) {
    const t = usePlacesT();
    const config = simple.configOf(node);
    if (node.type === nodes.stepNodeType("notify"))
        return (
            <Textarea
                aria-label={t("automations.simple.message")}
                placeholder={t("automations.simple.message")}
                disabled={disabled}
                maxLength={auto.LIMITS.message}
                value={String(config.message ?? "")}
                onChange={(event) => setConfig({ ...config, message: event.target.value })}
            />
        );
    if (node.type === nodes.stepNodeType("run")) {
        const id = String(config.automationId ?? "");
        const other = listing.siblings.find((one) => one.id === id);
        const scenes =
            !id || listing.scenes.some((one) => one.id === id) || !other
                ? listing.scenes
                : [...listing.scenes, other];
        return (
            <Select
                value={id}
                disabled={disabled}
                aria-label={t("automations.simple.scene")}
                placeholder={t("automations.simple.scene")}
                options={scenes.map((scene) => ({ value: scene.id, label: scene.name }))}
                onValueChange={(automationId) => setConfig({ ...config, automationId })}
            />
        );
    }

    const ids = simple.devicesOf(config);
    const offeredFor = (picked: readonly string[]): auto.StepDeviceAction[] => {
        const lists = picked.flatMap((id) => {
            const device = byId.get(id);
            return device ? [auto.stepActionsFor(device.kind, device.switchSettings)] : [];
        });
        if (lists.length === 0) return [...ON_OFF];
        return simple.SIMPLE_ACTIONS.filter(
            (action) => action !== "mirror" && lists.every((list) => list.includes(action))
        );
    };
    const setting = config.setting as
        | { target?: number; option?: string; on?: boolean }
        | undefined;
    const first = byId.get(ids[0] ?? "");
    const switchable: string[] =
        first?.climate
            ? kinds.CLIMATE_OPTIONS.filter((option) => first.climate!.options[option] !== undefined)
            : first?.air
              ? kinds.AIR_OPTIONS.filter((option) => first.air!.options[option] !== undefined)
              : [];
    const choose = (next: Record<string, unknown>, action: auto.StepDeviceAction) => {
        const { setting: _was, ...rest } = next;
        setConfig({
            ...rest,
            do: action,
            ...(action === "set-temperature"
                ? { setting: { action, target: setting?.target } }
                : action === "set-option"
                  ? { setting: { action, option: switchable[0], on: true } }
                  : {})
        });
    };

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <SimpleDevicePicker
                ids={ids}
                filter="operable"
                rooms={rooms}
                max={auto.LIMITS.targets}
                disabled={disabled}
                onChange={(next, picked) => {
                    const held = simple.withDevices(config, next);
                    const lists = picked.map((device) =>
                        auto.stepActionsFor(device.kind, device.switchSettings)
                    );
                    const does = config.do as auto.StepDeviceAction;
                    if (lists.every((list) => list.includes(does))) return setConfig(held);
                    const first = simple.SIMPLE_ACTIONS.find(
                        (action) =>
                            action !== "mirror" && lists.every((list) => list.includes(action))
                    );
                    if (first) choose(held, first);
                    else setConfig(held);
                }}
            />
            <Tiles
                label={t("automations.simple.do")}
                disabled={disabled}
                choices={offeredFor(ids).map((action) => ({
                    key: action,
                    label: t(
                        `automations.simple.actions.${action as Exclude<simple.SimpleAction, "mirror">}`
                    ),
                    on: config.do === action,
                    pick: () => choose(config, action)
                }))}
            />
            {config.do === "set-option" ? (
                <div className="flex min-w-0 flex-col gap-2">
                    <Select
                        value={setting?.option ?? ""}
                        disabled={disabled}
                        aria-label={t("automations.simple.option")}
                        placeholder={t("automations.simple.option")}
                        options={switchable.map((option) => ({
                            value: option,
                            label: optionText(option, first?.air !== undefined && !first.climate, t)
                        }))}
                        onValueChange={(option) =>
                            setConfig({
                                ...config,
                                setting: {
                                    action: "set-option",
                                    option,
                                    on: setting?.on ?? true
                                }
                            })
                        }
                    />
                    <Tiles
                        label={t("automations.simple.option")}
                        disabled={disabled}
                        choices={([true, false] as const).map((on) => ({
                            key: String(on),
                            label: t(`automations.simple.turns.${on ? "on" : "off"}`),
                            on: setting?.on === on,
                            pick: () =>
                                setConfig({
                                    ...config,
                                    setting: {
                                        action: "set-option",
                                        option: setting?.option ?? switchable[0],
                                        on
                                    }
                                })
                        }))}
                    />
                </div>
            ) : null}
            {config.do === "set-temperature" ? (
                <Amount
                    label={t("automations.simple.temperature")}
                    value={setting?.target}
                    disabled={disabled}
                    onChange={(target) =>
                        setConfig({ ...config, setting: { action: "set-temperature", target } })
                    }
                />
            ) : null}
        </div>
    );
}

function optionText(option: string, air: boolean, t: ReturnType<typeof usePlacesT>): string {
    return air
        ? kinds.airOptionText(option as kinds.AirOption, t)
        : kinds.climateOptionText(option as kinds.ClimateOption, t);
}

type ConditionKind = "device" | "time" | "weekday" | "sun";

function OnlyIf({
    check,
    placeId,
    byId,
    rooms,
    disabled,
    onChange
}: {
    check: GraphNode | null;
    placeId: string;
    byId: ReadonlyMap<string, DeviceView>;
    rooms: readonly RoomView[];
    disabled: boolean;
    onChange: (check: GraphNode | null) => void;
}) {
    const t = usePlacesT();
    const items = simple.conditionItems(check);
    const group = (check ? simple.configOf(check).groups : undefined) as
        | auto.ConditionGroup[]
        | undefined;
    const save = (next: auto.Condition[]) => {
        if (next.length === 0) return onChange(null);
        const first = group?.[0] ?? { id: auto.nodeIdOf(), match: "all" as const, items: [] };
        const base = check ?? simple.newNode(nodes.CONDITION_NODE_TYPE, { placeId, match: "all" });
        onChange({
            ...base,
            config: { ...simple.configOf(base), groups: [{ ...first, items: next }] }
        });
    };
    if (disabled && items.length === 0) return null;
    return (
        <Card title={t("automations.simple.onlyIf")}>
            {items.map((item, at) => {
                const set = (next: Record<string, unknown>) =>
                    save(
                        items.map((entry) =>
                            entry.id === item.id ? (next as unknown as auto.Condition) : entry
                        )
                    );
                return (
                    <Row
                        key={item.id}
                        divide={at > 0}
                        label={
                            at > 0
                                ? group?.[0]?.match === "any"
                                    ? t("automations.simple.or")
                                    : t("automations.simple.and")
                                : undefined
                        }
                        disabled={disabled}
                        onRemove={() => save(items.filter((entry) => entry.id !== item.id))}
                    >
                        {item.kind === "time" ? (
                            <div className="flex min-w-0 flex-wrap gap-2">
                                {(["from", "to"] as const).map((end) => (
                                    <fields.ClockField
                                        key={end}
                                        label={t(`automations.simple.${end}`)}
                                        path={[]}
                                        field={end}
                                        value={item[end]}
                                        disabled={disabled}
                                        onChange={(value) => set({ ...item, [end]: value })}
                                    />
                                ))}
                            </div>
                        ) : item.kind === "weekday" ? (
                            <fields.DaysPicker
                                path={[]}
                                days={item.days}
                                disabled={disabled}
                                onChange={(days) => set({ ...item, days })}
                            />
                        ) : item.kind === "sun" ? (
                            <p className="text-sm">
                                {words.describeCondition(
                                    item,
                                    words.lookupOf([], rooms, [], []),
                                    t
                                )}
                            </p>
                        ) : item.kind === "device" ? (
                            <>
                                <SimpleDevicePicker
                                    single
                                    ids={simple.devicesOf(
                                        item as unknown as Record<string, unknown>
                                    )}
                                    filter="any"
                                    rooms={rooms}
                                    max={1}
                                    disabled={disabled}
                                    onChange={([id]) =>
                                        set({ ...item, deviceId: id ?? "", is: "" })
                                    }
                                />
                                <Tiles
                                    label={t("automations.simple.onlyIf")}
                                    disabled={disabled}
                                    choices={outcomes(byId.get(item.deviceId), t).map(
                                        (outcome) => ({
                                            key: `${outcome.attribute}-${outcome.word}`,
                                            label: words.valueText(
                                                outcome.attribute,
                                                byId.get(item.deviceId)?.kind ?? "",
                                                outcome.word,
                                                t
                                            ),
                                            on:
                                                item.attribute === outcome.attribute &&
                                                item.is === outcome.word,
                                            pick: () =>
                                                set({
                                                    ...item,
                                                    attribute: outcome.attribute,
                                                    is: outcome.word
                                                })
                                        })
                                    )}
                                />
                            </>
                        ) : null}
                    </Row>
                );
            })}
            {!disabled && items.length < auto.LIMITS.conditionsPerGroup ? (
                <div className="flex flex-wrap gap-2">
                    {(["time", "weekday", "sun", "device"] as readonly ConditionKind[]).map(
                        (kind) => (
                            <Button
                                key={kind}
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => save([...items, auto.blankCondition(kind)])}
                            >
                                + {t(`automations.simple.conditions.${kind}`)}
                            </Button>
                        )
                    )}
                </div>
            ) : null}
        </Card>
    );
}
