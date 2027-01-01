"use client";

/**
 * The settings of a Places node in the central automation editor: the same
 * cards the Places editor draws for the block it stands for - target pickers
 * with sets, rooms and floors, the setting picker, sun, "for at least", ranges
 * and "Triggered by" - so a moved automation is changed with the fields it was
 * written with.
 *
 * A node's config is the Places block without its id (the node's id is it) and
 * with its place, so the card edits `{ ...config, id }` and hands back the same
 * minus the id.
 */

import { useEffect, useMemo, useState } from "react";
import { Select, Skeleton } from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import * as actions from "./actions";
import * as fields from "./flow-fields";
import { usePlacesT } from "../use-places-t";
import { RoomsProvider } from "./add-block";
import * as sun from "./sun-fields";
import { DayNightFields } from "./day-night-fields";
import { savePlaceLocationAction } from "../actions";
import type { Coordinate } from "@polaris/core";
import { dayNightOf, withDayNight } from "../../lib/automation-day-night";
import * as auto from "../../lib/automation-kinds";
import * as words from "../../lib/automation-words";
import * as summary from "../../lib/automation-summary";
import * as nodes from "../../lib/automation-nodes";
import { DevicesProvider, useKnownDevices } from "./device-select";
import { referencedDeviceIds } from "../../lib/automation-device-filters";
import type { LabelView, RoomView } from "../../lib/room-kinds";
import { ConditionGroupCard, StepCard, TriggerCard } from "./block-cards";

const { runAction } = hostUi.runAction;

/** What the central editor hands a Places node's fields. */
export interface HomeNodeFieldsProps {
    readonly node: { readonly id: string; readonly type: string; readonly config?: unknown };
    readonly setConfig: (config: unknown) => void;
    /** Runs a change that is no undo step; absent on an older dashboard. */
    readonly silently?: (work: () => void) => void;
    readonly disabled?: boolean;
}

interface Listing {
    readonly placeId: string;
    readonly has: actions.DeviceAvailability;
    readonly rooms: RoomView[];
    readonly labels: LabelView[];
    readonly siblings: { id: string; name: string }[];
    readonly privacyTargets: { target: string; label: string }[];
    readonly location: Coordinate | null;
    readonly canSetLocation: boolean;
}

const NO_ROOMS: RoomView[] = [];
const NO_LABELS: LabelView[] = [];

/** The config a card's block is saved as: the block without its id. */
function configOf<B extends { id: string }>(block: B, placeId: unknown): Record<string, unknown> {
    const { id: _id, ...rest } = block;
    return { ...rest, placeId };
}

/** The starting config of a Places node that has none, or null when it already has one. */
export function seedConfig(
    type: string,
    config: Record<string, unknown>,
    placeId: string
): Record<string, unknown> | null {
    const kind = type.split(".")[2] ?? "";
    if (type === nodes.CONDITION_NODE_TYPE) {
        // Picked with its conditions already said (day or night): only the place.
        if (Array.isArray(config.groups) && config.groups.length > 0)
            return typeof config.placeId === "string" ? null : { ...config, placeId };
        const group = { id: auto.nodeIdOf(), match: "all", items: [auto.blankCondition("device")] };
        return { placeId, match: "all", groups: [group] };
    }
    if (typeof config.kind === "string")
        return typeof config.placeId === "string" ? null : { ...config, placeId };
    if (
        (nodes.TRIGGER_NODE_KINDS as readonly string[]).includes(kind) &&
        type === nodes.triggerNodeType(kind as nodes.TriggerNodeKind)
    )
        return configOf(auto.blankTrigger(kind as auto.TriggerKind), placeId);
    if (
        (nodes.STEP_NODE_KINDS as readonly string[]).includes(kind) &&
        type === nodes.stepNodeType(kind as nodes.StepNodeKind)
    )
        return configOf(auto.blankStep(kind as auto.StepKind), placeId);
    return null;
}

export function HomeNodeFields({
    node,
    setConfig,
    silently = (work) => work(),
    disabled = false
}: HomeNodeFieldsProps) {
    const t = usePlacesT();
    const [listing, setListing] = useState<Listing | null>(null);
    const [error, setError] = useState("");
    /** The node whose day or night choice was opened into the full condition. */
    const [adjusting, setAdjusting] = useState<string | null>(null);
    /** A location set from here, and the place it was set on. */
    const [located, setLocated] = useState<{ placeId: string; location: Coordinate } | null>(null);

    const config = (node.config ?? {}) as Record<string, unknown>;
    const named = typeof config.placeId === "string" ? config.placeId : null;
    // The other automation, camera or privacy target this block names.
    const referencedNames = [
        config.automationId,
        config.target,
        typeof config.cameraId === "string" ? `camera:${config.cameraId}` : undefined
    ]
        .filter((value) => typeof value === "string" && value !== "")
        .join("\n");

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            const refs = referencedNames.split("\n").filter(Boolean);
            const result = await runAction(
                () => actions.nodeContextAction(named, refs),
                setError
            );
            if (cancelled || !result) return;
            if (result.error) {
                setError(result.error);
                return;
            }
            if (!result.context) return;
            setListing({
                placeId: result.context.placeId,
                has: result.context.has,
                rooms: result.context.rooms ?? NO_ROOMS,
                labels: result.context.labels ?? NO_LABELS,
                siblings: result.context.siblings,
                privacyTargets: result.context.privacyTargets ?? [],
                location: result.context.location ?? null,
                canSetLocation: result.context.canSetLocation ?? false
            });
        })();
        return () => {
            cancelled = true;
        };
    }, [named, referencedNames]);

    // A node just added from the central picker carries no block yet: start it as
    // the Places editor starts the same block, on the place the listing names.
    const seed =
        listing && !disabled ? seedConfig(node.type, config, named ?? listing.placeId) : null;
    useEffect(() => {
        if (seed) silently(() => setConfig(seed));
    }, [seed !== null, node.id]);

    const referenced = useMemo(() => referencedDeviceIds(node.config), [node.config]);
    const known = useKnownDevices(listing?.placeId ?? "", referenced, listing?.has, setError);
    const byId = known.byId;
    const devices = useMemo(() => [...byId.values()], [byId]);

    if (error && (!listing || !known.ready)) {
        return (
            <p role="alert" className="text-sm text-danger">
                {error}
            </p>
        );
    }
    if (!listing || !known.ready) return <Skeleton className="h-24 w-full" />;

    const placeId = named ?? listing.placeId;
    const path: (string | number)[] = [];
    const ignore = () => undefined;

    const lookup = words.lookupOf(
        devices,
        listing.rooms,
        listing.privacyTargets,
        listing.labels
    );
    let sentence = "";
    let body: React.ReactNode = null;
    if (node.type.startsWith(`${nodes.NODE_APP}.trigger.`)) {
        // Edited as it stands, even half filled in; the publish check says what is missing.
        const trigger = { ...config, id: node.id } as unknown as auto.Trigger;
        if (trigger.kind) sentence = summary.triggerSummary(trigger, lookup, devices, t);
        body = (
            <TriggerCard
                plain
                trigger={trigger}
                path={path}
                byId={byId}
                disabled={disabled}
                onChange={(next) => setConfig(configOf(next, placeId))}
                onRemove={ignore}
            />
        );
    } else if (node.type === nodes.CONDITION_NODE_TYPE) {
        const groups = (Array.isArray(config.groups) ? config.groups : []) as auto.ConditionGroup[];
        const match = config.match === "any" ? "any" : "all";
        const setGroups = (next: auto.ConditionGroup[]) =>
            setConfig({ ...config, placeId, groups: next });
        if (groups.length > 0)
            sentence = summary.conditionSummary(match, groups, lookup, t);
        const dayNight = adjusting === node.id ? null : dayNightOf(config);
        body = dayNight ? (
            <DayNightFields
                value={dayNight}
                disabled={disabled}
                onChange={(choice) => setConfig(withDayNight({ ...config, placeId }, choice))}
                onAdjust={() => setAdjusting(node.id)}
            />
        ) : (
            <div className="flex flex-col gap-3">
                {groups.length > 1 && (
                    <Select
                        value={match}
                        disabled={disabled}
                        aria-label={t("automations.nodeFields.groupsMatch")}
                        options={[
                            { value: "all", label: t("automations.editor.allOf") },
                            { value: "any", label: t("automations.editor.anyOf") }
                        ]}
                        onValueChange={(value) => setConfig({ ...config, match: value })}
                    />
                )}
                {groups.map((group, index) => (
                    <ConditionGroupCard
                        key={index}
                        plain
                        group={group}
                        path={[index]}
                        byId={byId}
                        disabled={disabled}
                        attempted={false}
                        onChange={(next) =>
                            setGroups(groups.map((entry, at) => (at === index ? next : entry)))
                        }
                        onRemove={() =>
                            groups.length > 1 && setGroups(groups.filter((_, at) => at !== index))
                        }
                    />
                ))}
            </div>
        );
    } else if (node.type.startsWith(`${nodes.NODE_APP}.action.`)) {
        const step = { ...config, id: node.id } as unknown as auto.Step;
        if (step.kind)
            sentence = summary.stepSummary(
                step,
                lookup,
                (id) => listing.siblings.find((one) => one.id === id)?.name,
                t
            );
        body = (
            <StepCard
                plain
                number={1}
                step={step}
                path={path}
                canControl
                byId={byId}
                siblings={listing.siblings}
                privacyTargets={listing.privacyTargets}
                disabled={disabled}
                onChange={(next) => setConfig(configOf(next, placeId))}
                onRemove={ignore}
            />
        );
    }

    const setLocation = async (location: Coordinate) => {
        const saved = await savePlaceLocationAction(placeId, location);
        if (saved.error) return saved.error;
        if (saved.location) setLocated({ placeId, location: saved.location });
    };
    const scope = {
        triggers: [],
        lookup,
        location: located?.placeId === placeId ? located.location : listing.location,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        setLocation: listing.canSetLocation && !disabled ? setLocation : undefined
    };

    return (
        <sun.AutomationScopeProvider value={scope}>
            <RoomsProvider value={listing.rooms ?? NO_ROOMS}>
                <fields.TargetPlaceProvider value={{ labels: listing.labels }}>
                    <DevicesProvider value={known}>
                    <div className="flex min-w-0 flex-col gap-3">
                        {sentence && (
                            <p aria-live="polite" className="min-w-0 break-words text-sm font-medium">
                                {sentence}
                            </p>
                        )}
                        {body}
                    </div>
                    </DevicesProvider>
                </fields.TargetPlaceProvider>
            </RoomsProvider>
        </sun.AutomationScopeProvider>
    );
}
