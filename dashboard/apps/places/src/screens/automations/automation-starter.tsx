"use client";

/**
 * Starting a new automation from Places: a name, then the central editor, where
 * every trigger, condition and step is offered from the first moment - Places'
 * own devices beside web requests, webhooks and other automations. A template
 * arrives there already laid out; nothing runs until it is published.
 */

import Link from "next/link";
import * as actions from "./actions";
import { Plus, X } from "lucide-react";
import { matchesFilter } from "../../lib/automation-device-filters";
import { DeviceSelect, DevicesProvider, useKnownDevices } from "./device-select";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { usePlacesT } from "../use-places-t";
import { dropAutomationsCache } from "./cache";
import { ArrowLeft, Loader2 } from "lucide-react";
import { hostUi } from "@polaris/app-host/client";
import * as auto from "../../lib/automation-kinds";
import type { DeviceView } from "../../lib/device-kinds";
import { startingDraft, type Draft } from "./block-cards";
import { Button, Input, Skeleton, cn } from "@polaris/ui";

const { runAction } = hostUi.runAction;
const { useDisplayFormat } = hostUi.displayFormat;

export function AutomationStarter({
    template,
    deviceId,
    cameraId = null,
    placeId
}: {
    template: string | null;
    deviceId: string | null;
    /** A camera it is started from, by "Create automation" on the camera. */
    cameraId?: string | null;
    placeId: string | null;
}) {
    const t = usePlacesT();
    const router = useRouter();
    const format = useDisplayFormat();
    const [draft, setDraft] = useState<Draft | null>(null);
    const [name, setName] = useState("");
    const [error, setError] = useState("");
    const [pending, setPending] = useState(false);
    // The "keep in sync" template asks for its devices here, so it is made whole
    // in one step instead of a trigger and a step that each name the same devices.
    const [context, setContext] = useState<actions.EditorContext | null>(null);
    const [mirrored, setMirrored] = useState<string[]>(["", ""]);
    const [renamed, setRenamed] = useState(false);
    const mirror = template === "mirror";
    const known = useKnownDevices(context?.placeId ?? "", [], context?.has, setError);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            const result = await runAction(
                () => actions.getAutomationAction(null, placeId),
                setError
            );
            if (cancelled || !result) return;
            if (result.error || !result.context) {
                setError(result.error ?? t("refusals.failed"));
                return;
            }
            const context = result.context;
            let from: DeviceView | undefined;
            if (deviceId) {
                const found = await runAction(
                    () => actions.devicesByIdsAction(context.placeId, [deviceId]),
                    setError
                );
                if (cancelled) return;
                from = found?.devices?.[0];
            }
            const next = startingDraft(
                template,
                from,
                context.placeId,
                auto.readerZone(format.preferences.timeZone),
                t,
                cameraId &&
                    (context.privacyTargets ?? []).some(
                        (option) => option.target === `camera:${cameraId}`
                    )
                    ? cameraId
                    : null
            );
            setDraft(next);
            setName(next.name);
            setContext(context);
            if (from) {
                known.remember([from]);
                if (matchesFilter(from, "mirrorable")) setMirrored([from.id, ""]);
            }
        })();
        return () => {
            cancelled = true;
        };
        // Read once: the reader's zone and words at that moment are what a template starts from.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const trimmed = name.trim();
    const chosen = mirrored.filter((id) => id !== "");
    const blocked = !draft || trimmed === "" || pending || (mirror && chosen.length < 2);

    const pick = (ids: string[], added?: DeviceView) => {
        setMirrored(ids);
        if (renamed) return;
        const names = ids
            .map((id) => (added?.id === id ? added : known.byId.get(id))?.name)
            .filter((entry): entry is string => Boolean(entry))
            .join(", ");
        if (names)
            setName(t("automations.templates.mirror.name", { names }).slice(0, auto.LIMITS.name));
    };
    const first = known.byId.get(mirrored[0] ?? "");

    const create = async () => {
        if (blocked || !draft) return;
        setPending(true);
        setError("");
        const result = await runAction(
            () =>
                actions.startAutomationAction({
                    name: trimmed,
                    placeId: draft.placeId,
                    definition: mirror
                        ? auto.mirrorDefinition(chosen, draft.definition.timeZone)
                        : draft.definition
                }),
            setError
        );
        if (!result?.id) {
            setPending(false);
            if (result?.error) setError(result.error);
            return;
        }
        dropAutomationsCache();
        router.replace(`/automations/${result.id}`);
    };

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
                <Button asChild size="sm" variant="ghost" className="px-2">
                    <Link
                        data-swipe-back
                        href={auto.placesAutomationsHref(draft?.placeId ?? placeId)}
                    >
                        <ArrowLeft className="size-4 shrink-0" />
                        {t("automations.editor.back")}
                    </Link>
                </Button>
            </div>
            <form
                className="mx-auto flex w-full max-w-md flex-col gap-3 rounded-lg border bg-card p-4"
                onSubmit={(event) => {
                    event.preventDefault();
                    void create();
                }}
            >
                <h2 className="text-base font-semibold">{t("automations.start.title")}</h2>
                <p className="text-sm text-muted-foreground">{t("automations.start.hint")}</p>
                {draft ? (
                    <label className="flex flex-col gap-1 text-sm">
                        <span>{t("automations.editor.name")} *</span>
                        <Input
                            autoFocus
                            value={name}
                            maxLength={auto.LIMITS.name}
                            placeholder={t("automations.editor.namePlaceholder")}
                            onChange={(event) => {
                                setRenamed(true);
                                setName(event.target.value);
                            }}
                        />
                    </label>
                ) : !error ? (
                    <Skeleton className="h-9 w-full" />
                ) : null}
                {draft && mirror && (
                    <fieldset className="flex min-w-0 flex-col gap-2">
                        <legend className="mb-1 text-sm">
                            {t("automations.mirror.devices")} *
                        </legend>
                        {!context?.has.mirrorable ? (
                            <p className="text-xs text-muted-foreground">
                                {t("automations.mirror.noDevices")}
                            </p>
                        ) : (
                            <DevicesProvider value={known}>
                                {mirrored.map((id, at) => (
                                    <div key={at} className="flex min-w-0 items-center gap-1">
                                        <DeviceSelect
                                            filter="mirrorable"
                                            // The first may be any; the rest are of its kind.
                                            kind={at === 0 ? undefined : first?.kind}
                                            value={id}
                                            exclude={mirrored.filter((one) => one && one !== id)}
                                            className="min-w-0 flex-1"
                                            placeholder={t("automations.fields.chooseDevice")}
                                            aria-label={t("automations.mirror.device", {
                                                number: at + 1
                                            })}
                                            missingLabel={t("automations.missingDevice")}
                                            onPick={(next) =>
                                                pick(
                                                    mirrored.map((entry, index) =>
                                                        index === at ? next.id : entry
                                                    ),
                                                    next
                                                )
                                            }
                                        />
                                        {mirrored.length > 2 && (
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                className="size-8 shrink-0 p-0"
                                                aria-label={t("automations.fields.removeDevice")}
                                                title={t("automations.fields.removeDevice")}
                                                onClick={() =>
                                                    pick(
                                                        mirrored.filter((_, index) => index !== at)
                                                    )
                                                }
                                            >
                                                <X className="size-4" />
                                            </Button>
                                        )}
                                    </div>
                                ))}
                                {mirrored.length < auto.MIRROR_MAX && (
                                    <div>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => pick([...mirrored, ""])}
                                        >
                                            <Plus className="size-4" />
                                            {t("automations.fields.addDevice")}
                                        </Button>
                                    </div>
                                )}
                            </DevicesProvider>
                        )}
                        <p className="text-xs text-muted-foreground">
                            {t("automations.mirror.hint")}
                        </p>
                    </fieldset>
                )}
                {error && (
                    <p
                        role="alert"
                        className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                    >
                        {error}
                    </p>
                )}
                <div className="flex justify-end">
                    <Button
                        type="submit"
                        size="sm"
                        aria-disabled={blocked || undefined}
                        className={cn(blocked && "opacity-60")}
                    >
                        {pending && <Loader2 className="size-4 shrink-0 animate-spin" />}
                        {t("automations.start.create")}
                    </Button>
                </div>
            </form>
        </div>
    );
}
