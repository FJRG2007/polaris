"use client";

/**
 * What the cameras noticed, newest first.
 *
 * Read as a list of pictures rather than a table of rows: the question somebody
 * has here is always "what was that", and a timestamp with the word "motion"
 * beside it does not answer it. Filtering is by camera and by kind, because
 * those are the two ways a real question is asked - "the front door, this
 * morning" and "people, anywhere".
 *
 * Paged by keyset rather than by page number. This is the table that grows
 * without limit, and asking for page forty of it is a query nobody should write.
 *
 * `?event=<id>` is what an alert and a notification link to. It is read by id
 * and put at the top of whatever is on screen, because a link followed two days
 * later names a moment that is pages down a list ordered newest first.
 */

import Image from "next/image";
import * as actions from "../actions";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { EventView } from "../../lib/events";
import { DetectionBox } from "../detection-box";
import { kindLabel } from "../detection-label";
import { usePlacesT } from "../use-places-t";
import { placesRefusalText } from "../../lib/refusal-text";
import type { CameraView } from "../../lib/cameras";
import { Bell, Check, Download, Link2, Loader2, Play, Star, Trash2 } from "lucide-react";
import { copyText } from "@polaris/ui/clipboard";
import { ImageViewer, type ViewedImage, type ViewerLabels } from "@polaris/ui/image-viewer";
import { footageFix, type FootageReason } from "../../lib/footage-reason";
import {
    Badge,
    Button,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Select,
    Skeleton,
    cn,
    DateInput,
    removingRow
} from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";

const { runAction } = hostUi.runAction;
const { MediaPlayer } = hostUi.mediaPlayer;
const { useDisplayFormat } = hostUi.displayFormat;
const { useAppUrl } = hostUi.appUrl;

/** Where an event's picture is served. */
const stillUrl = (id: string) => `/api/home/events/${id}/still`;

/** Save a same-origin address under the name the server gives it. */
function saveAs(url: string): void {
    const link = document.createElement("a");
    link.href = `${url}?download=1`;
    link.rel = "noopener";
    link.download = "";
    document.body.appendChild(link);
    link.click();
    link.remove();
}

/** What the list can be narrowed to; each reads as `events.kinds.<value>`. */
const KINDS = [
    "",
    "person",
    "face",
    "vehicle",
    "animal",
    "package",
    "motion",
    "tamper",
    "offline",
    "certificate"
] as const;

/** The shape every tile is drawn at. The stills are not all this shape - a
 *  still keeps whatever the camera sends - so it is also what the box drawn over
 *  one has to be told, or it is placed against the tile instead of against the
 *  picture inside it. */
const TILE_SHAPE = 16 / 9;

/** How long the thing was there, for a detector that followed it. Rounded to
 *  seconds: nobody reads a duration in milliseconds, and anything under one is
 *  an instant rather than a stay. */
function lasted(event: EventView): string | null {
    if (!event.endedAt) return null;
    const seconds = Math.round(
        (new Date(event.endedAt).getTime() - new Date(event.at).getTime()) / 1000
    );
    return seconds >= 1 ? `${seconds}s` : null;
}

export function EventsView({
    canControl,
    canManage = false
}: {
    canControl: boolean;
    /** Whether the reader may change a camera's settings, which is what the fix
     *  for a missing recording is. */
    canManage?: boolean;
}) {
    const format = useDisplayFormat();
    const appUrl = useAppUrl();
    const t = usePlacesT();
    /** The moment a link asked for, if any. */
    const asked = useSearchParams().get("event");
    const [events, setEvents] = useState<EventView[] | null>(null);
    const [cameras, setCameras] = useState<CameraView[]>([]);
    const [people, setPeople] = useState<{ id: string; name: string; subjectId: string }[]>([]);
    const [cameraId, setCameraId] = useState("");
    const [kind, setKind] = useState("");
    const [label, setLabel] = useState("");
    const [zone, setZone] = useState("");
    /** The watched areas anybody has drawn in this place, for the filter. Empty
     *  when nobody has drawn one, and then the filter is not offered at all. */
    const [zones, setZones] = useState<string[]>([]);
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [moment, setMoment] = useState<{
        event: EventView;
        clipId: string;
        offsetSeconds: number;
    } | null>(null);
    /** An event that was opened and has no footage, with the reason why. */
    const [missing, setMissing] = useState<{
        event: EventView;
        reason: FootageReason;
    } | null>(null);
    const [favoritesOnly, setFavoritesOnly] = useState(false);
    /** The event whose picture is open in the viewer. */
    const [viewing, setViewing] = useState<string | null>(null);
    const [note, setNote] = useState<string | null>(null);
    /** Each still's own shape, by event, learned as the pictures arrive. */
    const [shapes, setShapes] = useState<Record<string, number>>({});
    const [clearing, setClearing] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    /** A bulk delete is at work: the feed dims and says so until it is read back. */
    const [emptying, setEmptying] = useState(false);
    const [done, setDone] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            const [list, known, areas] = await Promise.all([
                actions.listCamerasAction(),
                actions.listPeopleAction(),
                actions.listPlaceZoneNamesAction()
            ]);
            if (cancelled) return;
            setCameras(list.cameras ?? []);
            setZones(areas.zones ?? []);
            setPeople(
                (known.people ?? []).map((person) => ({
                    id: person.id,
                    name: person.name,
                    subjectId: person.subjectId
                }))
            );
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        let cancelled = false;
        setEvents(null);
        setDone(false);
        void (async () => {
            const result = await actions.listEventsAction({
                cameraId: cameraId || null,
                kind: kind || null,
                label: label || null,
                zone: zone || null,
                from: from || null,
                to: to || null,
                favorite: favoritesOnly
            });
            if (cancelled) return;
            if (result.error) setError(result.error);
            let list = result.events ?? [];
            // Followed from a message or a notification, and the tile it names
            // is only on this page while it is recent. Read on its own and put
            // first, so a link always lands on the thing it promised.
            if (asked && !list.some((item) => item.id === asked)) {
                const one = await actions.getEventAction(asked);
                if (cancelled) return;
                if (one.event) list = [one.event, ...list];
            }
            setEvents(list);
        })();
        return () => {
            cancelled = true;
        };
    }, [asked, cameraId, kind, label, zone, from, to, favoritesOnly]);

    const loadMore = async () => {
        if (!events?.length) return;
        setLoadingMore(true);
        const result = await runAction(
            () =>
                actions.listEventsAction({
                    cameraId: cameraId || null,
                    kind: kind || null,
                    label: label || null,
                    zone: zone || null,
                    from: from || null,
                    to: to || null,
                    favorite: favoritesOnly,
                    before: events[events.length - 1]?.at ?? null
                }),
            setError
        );
        setLoadingMore(false);
        if (!result?.events) return;
        if (result.events.length === 0) setDone(true);
        setEvents((current) => [...(current ?? []), ...(result.events ?? [])]);
    };

    const remove = async (event: EventView) => {
        // Gone from the screen at once: a false positive is something somebody is
        // clearing off a list, and a list that pauses on each one is a list they
        // stop clearing. Put back if the server refuses.
        setEvents((current) => (current ?? []).filter((item) => item.id !== event.id));
        const result = await runAction(() => actions.deleteEventAction(event.id), setError);
        if (result?.error) {
            setError(result.error);
            setEvents((current) =>
                [event, ...(current ?? [])].sort((a, b) => b.at.localeCompare(a.at))
            );
        }
    };

    const clearShown = async () => {
        setEmptying(true);
        const result = await runAction(
            () =>
                actions.clearEventsAction({
                    cameraId: cameraId || null,
                    kind: kind || null,
                    label: label || null,
                    zone: zone || null,
                    from: from || null,
                    to: to || null,
                    favorite: favoritesOnly
                }),
            setError
        );
        // The dialog has said "Deleting..." until here; the feed stays dimmed for the read back.
        setClearing(false);
        if (result?.error) {
            setError(result.error);
            setEmptying(false);
            return;
        }
        // Read back rather than blanking the list. The delete works through
        // everything the filter matched, and a screen that empties itself either
        // way is a screen that says the job is done before it is - which is what
        // it did while the delete was quietly bounded to the first page.
        const again = await actions.listEventsAction({
            cameraId: cameraId || null,
            kind: kind || null,
            label: label || null,
            zone: zone || null,
            from: from || null,
            to: to || null,
            favorite: favoritesOnly
        });
        if (again.error) setError(again.error);
        setEvents(again.events ?? []);
        setDone(false);
        setEmptying(false);
    };

    const acknowledge = async (event: EventView) => {
        setEvents((current) =>
            (current ?? []).map((item) => (item.id === event.id ? { ...item, acked: true } : item))
        );
        const result = await runAction(() => actions.acknowledgeEventAction(event.id), setError);
        // Put it back the way it was if the server refused, rather than leaving
        // the screen claiming something that did not happen.
        if (result?.error) {
            setError(result.error);
            setEvents((current) =>
                (current ?? []).map((item) =>
                    item.id === event.id ? { ...item, acked: false } : item
                )
            );
        }
    };

    /**
     * What to call the person in an event.
     *
     * The event holds the subject the recognizer sent, which is fixed for life;
     * the name beside it is whatever they are called today. Resolving it here
     * rather than storing it twice is what makes correcting a name correct the
     * whole log instead of only what happens next.
     */
    const nameFor = (subject: string | null): string | null => {
        if (!subject) return null;
        // A recognized subject is shown by name; an outage's label is a sentence
        // Places wrote, and reads in the reader's words.
        return (
            people.find((person) => person.subjectId === subject)?.name ??
            placesRefusalText(t, subject)
        );
    };

    /** Puts the moment a link named where somebody can see it, once. */
    const showAsked = useCallback((node: HTMLLIElement | null) => {
        node?.scrollIntoView({ block: "center" });
    }, []);

    const openMoment = async (event: EventView) => {
        setMissing(null);
        setViewing(null);
        const result = await runAction(() => actions.momentAction(event.id), setError);
        if (!result) return;
        if (result.error) {
            setError(result.error);
            return;
        }
        const footage = result.footage;
        if (footage && "moment" in footage) {
            setMoment({ event, ...footage.moment });
            return;
        }
        // Said rather than opening an empty player: "nothing was kept" is an
        // answer, and it names the reason and the button that changes it.
        setMissing({ event, reason: footage && "reason" in footage ? footage.reason : "notSaved" });
    };

    const setFavorite = async (event: EventView, favorite: boolean) => {
        // Marked at once; put back if the server refuses.
        const mark = (value: boolean) =>
            setEvents((current) =>
                (current ?? []).map((item) =>
                    item.id === event.id ? { ...item, favorite: value } : item
                )
            );
        mark(favorite);
        const result = await runAction(
            () => actions.setEventFavoriteAction(event.id, favorite),
            setError
        );
        if (result?.error) {
            setError(result.error);
            mark(!favorite);
        }
    };

    const copyLink = (event: EventView) => {
        void copyText(`${appUrl}/places/events?event=${event.id}`).then((copied) =>
            copied ? setNote(t("events.linkCopied")) : setError(t("events.linkNotCopied"))
        );
    };

    /** Turn on recording for the camera of the event that had none. */
    const keepFootage = async (event: EventView) => {
        const result = await runAction(
            () => actions.switchCameraAction(event.cameraId, { recording: "motion" }),
            setError
        );
        if (!result?.camera) {
            setError(result?.error ?? t("cameras.switchFailed"));
            return;
        }
        setMissing(null);
        setNote(t("events.recordingOn", { camera: event.cameraName }));
    };

    const pictured = (events ?? []).filter((event) => event.stillKey);
    const gallery: ViewedImage[] = pictured.map((event) => ({
        url: stillUrl(event.id),
        name: `${event.cameraName} ${format.dateTime(event.at)}`,
        forwardable: false
    }));
    const viewed = gallery.find((image) => image.url === (viewing ? stillUrl(viewing) : ""));
    const eventOf = (image: ViewedImage) =>
        pictured.find((event) => stillUrl(event.id) === image.url);
    const viewerLabels: ViewerLabels = {
        zoomIn: t("events.viewer.zoomIn"),
        zoomOut: t("events.viewer.zoomOut"),
        more: t("events.viewer.more"),
        close: t("events.viewer.close"),
        previous: t("events.viewer.previous"),
        next: t("events.viewer.next"),
        position: (index, count) => t("events.viewer.position", { index, count })
    };

    return (
        <div className="flex flex-col gap-4">
            {/* Two columns of filters on a phone, so they do not fill it. */}
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                <Select
                    value={cameraId}
                    onValueChange={setCameraId}
                    className="w-full sm:w-52"
                    aria-label={t("cameras.columns.camera")}
                    options={[
                        { value: "", label: t("clips.everyCamera") },
                        ...cameras.map((camera) => ({ value: camera.id, label: camera.name }))
                    ]}
                />
                <Select
                    value={kind}
                    onValueChange={setKind}
                    className="w-full sm:w-44"
                    aria-label={t("events.what")}
                    options={KINDS.map((value) => ({
                        value,
                        label: t(`events.kinds.${value || "all"}`)
                    }))}
                />
                {people.length > 0 ? (
                    <Select
                        value={label}
                        onValueChange={setLabel}
                        className="w-full sm:w-44"
                        aria-label={t("events.who")}
                        options={[
                            { value: "", label: t("events.anybody") },
                            // Filtered on the subject the recognizer wrote into
                            // the event, shown under whatever they are called
                            // now: a name corrected here still finds everything
                            // recorded before the correction.
                            ...people.map((person) => ({
                                value: person.subjectId,
                                label: person.name
                            }))
                        ]}
                    />
                ) : null}
                {zones.length > 0 ? (
                    <Select
                        value={zone}
                        onValueChange={setZone}
                        className="w-full sm:w-44"
                        aria-label={t("events.where")}
                        options={[
                            { value: "", label: t("events.anywhere") },
                            ...zones.map((name) => ({ value: name, label: name }))
                        ]}
                    />
                ) : null}
                <DateInput
                    mode="datetime"
                    value={from}
                    onChange={(event) => setFrom(event.target.value)}
                    aria-label={t("events.from")}
                    className="col-span-2 w-full sm:w-56"
                />
                <DateInput
                    mode="datetime"
                    value={to}
                    onChange={(event) => setTo(event.target.value)}
                    aria-label={t("events.to")}
                    className="col-span-2 w-full sm:w-56"
                />
                <Button
                    variant={favoritesOnly ? "secondary" : "ghost"}
                    size="sm"
                    aria-pressed={favoritesOnly}
                    onClick={() => setFavoritesOnly((value) => !value)}
                >
                    <Star className={cn("size-4 shrink-0", favoritesOnly && "fill-current")} />
                    {t("events.favorites")}
                </Button>
                {cameraId || kind || label || zone || from || to ? (
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                            setCameraId("");
                            setKind("");
                            setLabel("");
                            setZone("");
                            setFrom("");
                            setTo("");
                        }}
                    >
                        {t("events.clearFilters")}
                    </Button>
                ) : null}
                {canControl && (events?.length ?? 0) > 0 ? (
                    <Button
                        variant="ghost"
                        size="sm"
                        disabled={emptying}
                        onClick={() => setClearing(true)}
                    >
                        <Trash2 className="size-4 shrink-0" />
                        {emptying ? t("events.deleting") : t("events.deleteThese")}
                    </Button>
                ) : null}
            </div>

            {error ? <p className="text-[0.75rem] text-danger">{error}</p> : null}
            {note ? (
                <p role="status" className="text-[0.75rem] text-foreground-subtle">
                    {note}
                </p>
            ) : null}

            {events === null ? (
                <FeedSkeleton />
            ) : events.length === 0 ? (
                <EmptyState
                    icon={<Bell />}
                    title={t("events.emptyTitle")}
                    description={t("events.emptyBody")}
                />
            ) : (
                <>
                    <ul
                        inert={emptying || undefined}
                        className={cn(
                            "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3",
                            emptying && removingRow
                        )}
                    >
                        {events.map((event) => (
                            <li
                                key={event.id}
                                ref={event.id === asked ? showAsked : undefined}
                                className={cn(
                                    "overflow-hidden rounded-lg border bg-card",
                                    event.id === asked ? "border-primary" : "border-border",
                                    event.acked && "opacity-60"
                                )}
                            >
                                <button
                                    type="button"
                                    style={{ aspectRatio: TILE_SHAPE }}
                                    className="relative block w-full cursor-zoom-in bg-background"
                                    onClick={() =>
                                        event.stillKey ? setViewing(event.id) : void openMoment(event)
                                    }
                                    aria-label={t("events.see", {
                                        camera: event.cameraName,
                                        at: format.dateTime(event.at)
                                    })}
                                >
                                    {event.stillKey ? (
                                        // Drawn whole rather than cropped to
                                        // fill: the box below is in fractions of
                                        // the frame, and a box over a cropped
                                        // picture points at the wrong part of it.
                                        // Its own shape is read off it as it
                                        // loads, because that is what says where
                                        // in the tile the picture ended up.
                                        <Image
                                            src={`/api/home/events/${event.id}/still`}
                                            alt=""
                                            fill
                                            sizes="(min-width: 1280px) 33vw, (min-width: 640px) 50vw, 100vw"
                                            className="object-contain"
                                            onLoad={(loaded) => {
                                                const { naturalWidth, naturalHeight } =
                                                    loaded.currentTarget;
                                                if (naturalWidth <= 0 || naturalHeight <= 0) return;
                                                setShapes((current) =>
                                                    current[event.id]
                                                        ? current
                                                        : {
                                                              ...current,
                                                              [event.id]:
                                                                  naturalWidth / naturalHeight
                                                          }
                                                );
                                            }}
                                            unoptimized
                                        />
                                    ) : (
                                        <span className="flex size-full items-center justify-center text-[0.6875rem] text-foreground-subtle">
                                            {t("events.noPicture")}
                                        </span>
                                    )}
                                    {event.stillKey ? (
                                        <DetectionBox
                                            box={event.box}
                                            label={nameFor(event.label) ?? kindLabel(event.kind, t)}
                                            picture={shapes[event.id] ?? null}
                                            tile={TILE_SHAPE}
                                        />
                                    ) : null}
                                </button>
                                <div className="flex items-start justify-between gap-2 border-t border-border px-3 py-2">
                                    <div className="min-w-0">
                                        <p className="truncate text-[0.8125rem] text-foreground">
                                            {nameFor(event.label) ?? kindLabel(event.kind, t)}
                                        </p>
                                        <p className="truncate text-[0.6875rem] text-foreground-subtle">
                                            {[
                                                event.cameraName,
                                                format.dateTime(event.at),
                                                event.zones.length > 0
                                                    ? event.zones.join(", ")
                                                    : null,
                                                lasted(event)
                                            ]
                                                .filter(Boolean)
                                                .join(" - ")}
                                        </p>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1">
                                        {event.score !== null ? (
                                            <Badge variant="neutral" title={t("events.score")}>
                                                {event.score}
                                            </Badge>
                                        ) : null}
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            aria-label={t("events.watch")}
                                            title={t("events.watch")}
                                            onClick={() => void openMoment(event)}
                                        >
                                            <Play className="size-4 shrink-0" />
                                        </Button>
                                        {canControl ? (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                aria-pressed={event.favorite}
                                                aria-label={
                                                    event.favorite
                                                        ? t("events.unfavorite")
                                                        : t("events.favorite")
                                                }
                                                title={
                                                    event.favorite
                                                        ? t("events.unfavorite")
                                                        : t("events.favorite")
                                                }
                                                onClick={() => void setFavorite(event, !event.favorite)}
                                            >
                                                <Star
                                                    className={cn(
                                                        "size-4 shrink-0",
                                                        event.favorite && "fill-current text-warning"
                                                    )}
                                                />
                                            </Button>
                                        ) : null}
                                        {canControl && !event.acked ? (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                aria-label={t("events.markSeen")}
                                                title={t("events.markSeen")}
                                                onClick={() => acknowledge(event)}
                                            >
                                                <Check className="size-4 shrink-0" />
                                            </Button>
                                        ) : null}
                                        {canControl ? (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                aria-label={t("events.deleteThis")}
                                                title={t("events.deleteNothing")}
                                                onClick={() => void remove(event)}
                                            >
                                                <Trash2 className="size-4 shrink-0" />
                                            </Button>
                                        ) : null}
                                    </div>
                                </div>
                            </li>
                        ))}
                    </ul>
                    {!done ? (
                        <div className="flex justify-center">
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={loadMore}
                                disabled={loadingMore}
                            >
                                {loadingMore ? (
                                    <Loader2 className="size-4 shrink-0 animate-spin" />
                                ) : null}
                                {t("clips.older")}
                            </Button>
                        </div>
                    ) : null}
                </>
            )}
            {clearing ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => !open && !emptying && setClearing(false)}
                    pending={emptying}
                    name={t("events.theseDetections")}
                    kind="detections"
                    requireTyping={false}
                    title={t("events.deleteAllTitle")}
                    question={t("events.deleteAllBody")}
                    confirmLabel={t("events.deleteThem")}
                    onConfirm={() => void clearShown()}
                />
            ) : null}

            <ImageViewer
                image={viewed ?? null}
                onClose={() => setViewing(null)}
                gallery={gallery}
                labels={viewerLabels}
                onNavigate={(image) => setViewing(eventOf(image)?.id ?? null)}
                menu={({ image, Item, Separator }) => {
                    const event = eventOf(image);
                    if (!event) return null;
                    return (
                        <>
                            <Item onSelect={() => void openMoment(event)}>
                                <Play className="size-3.5" />
                                {t("events.watch")}
                            </Item>
                            {canControl ? (
                                <Item onSelect={() => void setFavorite(event, !event.favorite)}>
                                    <Star className="size-3.5" />
                                    {event.favorite ? t("events.unfavorite") : t("events.favorite")}
                                </Item>
                            ) : null}
                            <Separator />
                            <Item onSelect={() => saveAs(stillUrl(event.id))}>
                                <Download className="size-3.5" />
                                {t("events.downloadImage")}
                            </Item>
                            {event.clipId ? (
                                <Item onSelect={() => saveAs(`/api/home/clips/${event.clipId}/video`)}>
                                    <Download className="size-3.5" />
                                    {t("events.downloadClip")}
                                </Item>
                            ) : null}
                            <Item onSelect={() => copyLink(event)}>
                                <Link2 className="size-3.5" />
                                {t("events.copyLink")}
                            </Item>
                        </>
                    );
                }}
            />

            {missing ? (
                <NoFootageDialog
                    reason={missing.reason}
                    camera={missing.event.cameraName}
                    canManage={canManage}
                    cameraId={missing.event.cameraId}
                    onTurnOn={() => void keepFootage(missing.event)}
                    onClose={() => setMissing(null)}
                />
            ) : null}

            {moment ? (
                <MomentDialog
                    title={t("events.momentTitle", {
                        what: nameFor(moment.event.label) ?? kindLabel(moment.event.kind, t),
                        camera: moment.event.cameraName,
                        at: format.dateTime(moment.event.at)
                    })}
                    clipId={moment.clipId}
                    offsetSeconds={moment.offsetSeconds}
                    onClose={() => setMoment(null)}
                />
            ) : null}
        </div>
    );
}

/**
 * The footage of one moment.
 *
 * Seeked with a media fragment on the URL rather than by setting currentTime
 * after load: the range request that produces is what makes a jump into the
 * middle of a segment instant instead of a download of everything before it.
 */
function MomentDialog({
    title,
    clipId,
    offsetSeconds,
    onClose
}: {
    title: string;
    clipId: string;
    offsetSeconds: number;
    onClose: () => void;
}) {
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-4xl">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                </DialogHeader>
                {/* The fragment is what opens it at the moment the event
                    happened rather than at the start of the clip. */}
                <MediaPlayer
                    kind="video"
                    autoPlay
                    src={`/api/home/clips/${clipId}/video#t=${offsetSeconds}`}
                    // Without the fragment: what is saved is the clip, not the
                    // moment somebody was sent to inside it.
                    download={`/api/home/clips/${clipId}/video?download=1`}
                    className="overflow-hidden rounded-md border border-border bg-black"
                />
            </DialogContent>
        </Dialog>
    );
}

function FeedSkeleton() {
    return (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((index) => (
                <div
                    key={index}
                    className="overflow-hidden rounded-lg border border-border bg-card"
                >
                    <Skeleton className="aspect-video w-full rounded-none" />
                    <div className="border-t border-border px-3 py-2">
                        <Skeleton className="h-3.5 w-32" />
                    </div>
                </div>
            ))}
        </div>
    );
}

/**
 * Why there is nothing to watch, and what to do about it.
 *
 * A dead end is the worst thing a log can offer: the reader came here for the
 * footage. So every reason says what happened in the camera's own terms, and
 * the ones that can be fixed carry the button that fixes them - for somebody who
 * may change settings; everybody else is told whom to ask instead.
 */
function NoFootageDialog({
    reason,
    camera,
    cameraId,
    canManage,
    onTurnOn,
    onClose
}: {
    reason: FootageReason;
    camera: string;
    cameraId: string;
    canManage: boolean;
    onTurnOn: () => void;
    onClose: () => void;
}) {
    const t = usePlacesT();
    const fix = footageFix(reason);
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("events.noFootage")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <p className="text-[0.8125rem] text-foreground-subtle">
                        {t(`events.reasons.${reason}`, { camera })}
                    </p>
                    {fix !== "none" && !canManage ? (
                        <p className="text-[0.75rem] text-foreground-subtle">
                            {t("events.askManager")}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        {fix === "turnOnRecording" && canManage ? (
                            <Button size="sm" onClick={onTurnOn}>
                                {t("events.fix.turnOnRecording")}
                            </Button>
                        ) : null}
                        {fix !== "none" && canManage ? (
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                    window.location.assign(`/places/cameras?open=${cameraId}`)
                                }
                            >
                                {t("events.fix.openSettings")}
                            </Button>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={onClose}>
                            {t("events.close")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
