"use client";

/**
 * Choosing files, from wherever they are.
 *
 * One dialog for every screen in Polaris that accepts a file, because the
 * alternative is what was here before: a bare "choose a file" button on each,
 * and a reader who has the thing they want to attach sitting in their own Drive
 * has to download it and upload it again.
 *
 * The shape is the one everybody already knows - somewhere recent, your own
 * files, the ones other people shared, and your machine - and it hands back
 * where the files ARE rather than their bytes. That distinction is the whole
 * design: attaching something already on this server has to be the server
 * copying it, not a round trip out to the browser and back.
 */

import type { PickedFile } from "./picked-file";
import { DropZone } from "@/components/drop-zone";
import { moveFocus } from "./grid-keys";
import { CameraCapture } from "./camera-capture";
import { WebImageSearch } from "./web-image-search";
import { webImageTypes } from "./web-image-types";
import { cameraAvailable, cameraKinds } from "./camera-kinds";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { GridIcon, type TileEntry } from "@/app/(app)/drive/grid-icon";
import { ViewModeToggle } from "@/app/(app)/drive/view-toggle";
import {
    PICKER_VIEW_MODES,
    rememberViewMode,
    rememberedViewMode,
    type DriveViewMode
} from "@/app/(app)/drive/view-mode";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn, Button, Dialog, DialogContent, EmptyState, Input, Select } from "@polaris/ui";
import {
    ArrowLeft,
    Camera,
    Check,
    Clock,
    File as FileIcon,
    Folder,
    FolderUp,
    Globe,
    HardDrive,
    Link2,
    Loader2,
    Search,
    Upload,
    Users
} from "lucide-react";

/** Where the dialog is looking. */
export type FilePickerTab = "recent" | "mine" | "shared" | "upload" | "camera" | "web" | "url";

/** Each is named as `files.tabs.<id>`. */
const TABS: readonly { id: FilePickerTab; icon: typeof Clock }[] = [
    { id: "recent", icon: Clock },
    { id: "mine", icon: HardDrive },
    { id: "shared", icon: Users },
    { id: "upload", icon: Upload },
    { id: "camera", icon: Camera },
    { id: "web", icon: Globe },
    { id: "url", icon: Link2 }
];

/** What a listing row looks like, whichever endpoint answered. */
interface Entry {
    readonly name: string;
    readonly path: string;
    readonly kind: TileEntry["kind"];
    readonly size: string;
    readonly modifiedAt: string;
}

/** One of the storages this reader can reach. */
interface Source {
    readonly id: string;
    readonly name: string;
    readonly shared: boolean;
    readonly rootPath: string;
}

/** The layouts the picker offers. Drive's photo view is for looking through a
 *  folder of pictures, not for choosing one. */
const VIEWS: readonly DriveViewMode[] = ["list", "grid"];

/** The kinds worth filtering by. Named for what somebody is looking for rather
 *  than for a MIME type, which is not a thing anybody thinks in. */
const KINDS: readonly {
    id: "image" | "document" | "sheet" | "media" | "archive";
    matches: RegExp;
}[] = [
    { id: "image", matches: /\.(?:png|jpe?g|gif|webp|avif|bmp|svg|heic)$/i },
    { id: "document", matches: /\.(?:pdf|docx?|odt|rtf|txt|md|pages)$/i },
    { id: "sheet", matches: /\.(?:xlsx?|ods|csv|numbers)$/i },
    { id: "media", matches: /\.(?:mp3|wav|flac|m4a|ogg|mp4|mov|mkv|webm|avi)$/i },
    { id: "archive", matches: /\.(?:zip|tar|gz|bz2|xz|7z|rar)$/i }
];

/** What a wildcard MIME type in an `accept` covers, by name. */
const FAMILIES: Readonly<Record<string, RegExp>> = {
    "image/*": /\.(?:png|jpe?g|gif|webp|avif|bmp|svg|heic)$/i,
    "audio/*": /\.(?:mp3|wav|flac|m4a|aac|ogg|oga|opus|webm)$/i,
    "video/*": /\.(?:mp4|mov|mkv|webm|avi)$/i
};

/** The extensions one `accept` entry stands for: itself when it is one, the
 *  usual ones for an exact MIME type, nothing for a wildcard. */
function extensionsOf(entry: string): string[] {
    if (entry.startsWith(".")) return [entry];
    if (entry === "image/jpeg") return [".jpg", ".jpeg"];
    if (entry === "image/svg+xml") return [".svg"];
    const exact = /^(?:image|audio|video)\/([a-z0-9]+)$/.exec(entry);
    return exact ? [`.${exact[1]}`] : [];
}

/** Where the dialog opens: always on Upload, the reader's own machine, so no
 *  screen opens it somewhere else. A screen with nowhere to put an upload
 *  opens on recent files instead, since it has no Upload tab. */
export function openingTab(storageOnly: boolean): FilePickerTab {
    return storageOnly ? "recent" : "upload";
}

export function FilePickerDialog({
    onPick,
    onClose,
    accept,
    multiple = true,
    title,
    storageOnly = false,
    local = false,
    folders = false
}: {
    onPick: (files: PickedFile[]) => void;
    onClose: () => void;
    /** The extensions the screen can take, written as a file input's `accept`.
     *  The listing hides everything else, so a file this screen cannot use is
     *  not chosen and then refused after the round trip that fetched it. */
    accept?: string;
    multiple?: boolean;
    title?: string;
    /** Offer only files already on a storage, for a screen that points at a
     *  file where it is and so has nowhere to put an upload. */
    storageOnly?: boolean;
    /** The file stays on this computer (a device's picture): the Upload tab
     *  reads Select, since what is chosen there is read here and sent nowhere. */
    local?: boolean;
    /** The Upload tab also takes a whole folder off this computer, every file
     *  in it with its path inside the folder, so one "Add files" takes either. */
    folders?: boolean;
}) {
    const t = useTranslations("components");
    const heading = title ?? t("files.title");
    const [tab, setTab] = useState<FilePickerTab>(() => openingTab(storageOnly));
    const [sources, setSources] = useState<Source[]>([]);
    const [sourceId, setSourceId] = useState("");
    const [path, setPath] = useState("");
    const [entries, setEntries] = useState<Entry[]>([]);
    const [loading, setLoading] = useState(false);
    const [problem, setProblem] = useState("");
    const [query, setQuery] = useState("");
    const [kind, setKind] = useState("");
    const [chosen, setChosen] = useState<Record<string, Entry>>({});
    const [address, setAddress] = useState("");
    const [view, setView] = useState<DriveViewMode>("list");
    const file = useRef<HTMLInputElement | null>(null);
    const directory = useRef<HTMLInputElement | null>(null);
    // A folder is offered only where the browser can open one: every desktop
    // browser reads `webkitdirectory`; a phone that does not gets files only.
    const takesFolders =
        folders &&
        multiple &&
        !local &&
        !storageOnly &&
        typeof HTMLInputElement !== "undefined" &&
        "webkitdirectory" in HTMLInputElement.prototype;
    const listing = useRef<HTMLUListElement | null>(null);
    // The camera is offered only to a screen that takes pictures or video, and
    // only on a device that has one; until that is known the tab stays hidden.
    const kinds = useMemo(() => cameraKinds(accept, storageOnly), [accept, storageOnly]);
    const [camera, setCamera] = useState<{ phone: boolean } | null>(null);
    // Searching the web is offered to every screen that takes images it can
    // hand back: a PNG, JPEG, WebP or GIF.
    const webTypes = useMemo(() => webImageTypes(accept, storageOnly), [accept, storageOnly]);
    useEffect(() => {
        if (!kinds.photo && !kinds.video) return;
        let gone = false;
        void cameraAvailable(window).then((available) => {
            if (gone || !available) return;
            setCamera({ phone: window.matchMedia?.("(pointer: coarse)").matches ?? false });
        });
        return () => {
            gone = true;
        };
    }, [kinds]);

    // Which answer belongs to the listing on screen. A slow folder must not
    // overwrite the one somebody has since opened.
    const wanted = useRef("");

    useEffect(() => {
        void (async () => {
            try {
                const answer = await fetch("/api/drive/sources", { cache: "no-store" });
                if (!answer.ok) return;
                const body = (await answer.json()) as { sources?: Source[] };
                setSources(body.sources ?? []);
            } catch {
                // No storage reachable. The Upload and address tabs still work,
                // which is the whole of what this dialog has to keep doing.
            }
        })();
    }, []);

    const browsing = tab === "recent" || tab === "mine" || tab === "shared";
    const forTab = useMemo(
        () => sources.filter((one) => (tab === "shared" ? one.shared : !one.shared)),
        [sources, tab]
    );
    const active = sourceId || forTab[0]?.id || "";

    useEffect(() => {
        if (!browsing || !active) {
            if (browsing) setEntries([]);
            return;
        }
        const asked = `${tab}:${active}:${path}:${query}`;
        wanted.current = asked;
        setLoading(true);
        setProblem("");
        const timer = setTimeout(
            () => {
                void (async () => {
                    try {
                        const url = query.trim()
                            ? `/api/drive/search?c=${encodeURIComponent(active)}&q=${encodeURIComponent(query.trim())}`
                            : tab === "recent"
                              ? `/api/drive/recent?c=${encodeURIComponent(active)}`
                              : `/api/drive/list?c=${encodeURIComponent(active)}&p=${encodeURIComponent(path)}`;
                        const answer = await fetch(url, { cache: "no-store" });
                        const body = (await answer.json()) as { entries?: Entry[]; error?: string };
                        if (wanted.current !== asked) return;
                        if (body.error) {
                            setProblem(t("files.folderFailed"));
                            setEntries([]);
                            return;
                        }
                        setEntries(body.entries ?? []);
                    } catch {
                        if (wanted.current === asked) setProblem(t("files.folderFailed"));
                    } finally {
                        if (wanted.current === asked) setLoading(false);
                    }
                })();
                // Typed searches settle; opening a folder does not wait.
            },
            query.trim() ? 250 : 0
        );
        return () => clearTimeout(timer);
    }, [browsing, tab, active, path, query]);

    // Each folder opens in the layout it was last left in here, the way Drive
    // remembers its own; one never chosen keeps the layout already on screen.
    const folder = `${tab}:${path}`;
    useEffect(() => {
        if (!active) return;
        const remembered = rememberedViewMode(active, folder, PICKER_VIEW_MODES);
        if (remembered && VIEWS.includes(remembered)) setView(remembered);
    }, [active, folder]);

    function chooseView(mode: DriveViewMode): void {
        setView(mode);
        if (active) rememberViewMode(active, folder, mode, PICKER_VIEW_MODES);
    }

    /** Arrow keys move between entries: one at a time in the list, by row and
     *  column in the grid. Enter and Space press the focused one as usual. */
    function onEntryKeys(event: React.KeyboardEvent<HTMLUListElement>): void {
        moveFocus(event, listing.current, "[data-picker-entry]", view === "grid");
    }

    /** Whether one name is something the screen asked for. Nothing when it asked
     *  for anything, which is most screens. */
    const takes = useMemo(() => {
        const wanted = (accept ?? "")
            .split(",")
            .map((one) => one.trim().toLowerCase())
            .filter(Boolean);
        const extensions = wanted.flatMap(extensionsOf);
        const families = wanted.flatMap((one) => FAMILIES[one] ?? []);
        // A type this cannot name an extension for: show everything rather than
        // hide a file the screen would have taken.
        const unnamed = wanted.some(
            (one) => !one.startsWith(".") && !FAMILIES[one] && extensionsOf(one).length === 0
        );
        if (unnamed || (extensions.length === 0 && families.length === 0)) return null;
        return (name: string) =>
            extensions.some((one) => name.toLowerCase().endsWith(one)) ||
            families.some((one) => one.test(name));
    }, [accept]);

    const shown = useMemo(() => {
        const filter = KINDS.find((one) => one.id === kind);
        return entries.filter((entry) => {
            if (entry.kind === "dir") return !filter;
            if (takes && !takes(entry.name)) return false;
            return !filter || filter.matches.test(entry.name);
        });
    }, [entries, kind, takes]);

    const toggle = useCallback(
        (entry: Entry) => {
            const key = `${active}:${entry.path}`;
            setChosen((held) => {
                if (held[key]) {
                    const { [key]: _gone, ...rest } = held;
                    return rest;
                }
                return multiple ? { ...held, [key]: entry } : { [key]: entry };
            });
        },
        [active, multiple]
    );

    function done(): void {
        const picks: PickedFile[] = Object.entries(chosen).map(([key, entry]) => ({
            kind: "drive",
            connectionId: key.slice(0, key.indexOf(":")),
            path: entry.path,
            name: entry.name,
            size: Number(entry.size) || 0
        }));
        if (picks.length === 0) return;
        onPick(picks);
        onClose();
    }

    function fromComputer(list: FileList | readonly File[] | null): void {
        const files = [...(list ?? [])];
        if (files.length === 0) return;
        onPick(
            (multiple ? files : files.slice(0, 1)).map((one) => ({ kind: "upload", file: one }))
        );
        onClose();
    }

    const picked = Object.keys(chosen).length;

    return (
        <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent className="max-w-3xl">
                <div className="flex h-[30rem] min-h-0 flex-col">
                    <h2 className="mb-3 shrink-0 pe-8 text-[15px] font-semibold tracking-tight">
                        {heading}
                    </h2>

                    <div className="flex min-h-0 flex-1 flex-col gap-3 sm:flex-row">
                        <nav
                            className="flex shrink-0 gap-0.5 overflow-x-auto sm:block sm:w-40 sm:space-y-0.5 sm:overflow-visible"
                            aria-label={t("files.where")}
                        >
                            {TABS.filter(
                                (entry) =>
                                    (!storageOnly ||
                                        (entry.id !== "upload" && entry.id !== "url")) &&
                                    (entry.id !== "camera" || camera !== null) &&
                                    (entry.id !== "web" || webTypes.length > 0)
                            ).map((entry) => (
                                <button
                                    key={entry.id}
                                    type="button"
                                    className={cn(
                                        "flex shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-[13px] sm:w-full",
                                        tab === entry.id
                                            ? "bg-card text-foreground"
                                            : "text-muted-foreground hover:bg-card/60 hover:text-foreground"
                                    )}
                                    aria-current={tab === entry.id ? "page" : undefined}
                                    onClick={() => {
                                        setTab(entry.id);
                                        setPath("");
                                        setQuery("");
                                        setSourceId("");
                                    }}
                                >
                                    <entry.icon className="size-4 shrink-0" aria-hidden />
                                    <span
                                        className="min-w-0 truncate"
                                        title={t(`files.tabs.${local && entry.id === "upload" ? "select" : entry.id}`)}
                                    >
                                        {t(`files.tabs.${local && entry.id === "upload" ? "select" : entry.id}`)}
                                    </span>
                                </button>
                            ))}
                        </nav>

                        <div className="flex min-h-0 min-w-0 flex-1 flex-col rounded-md border border-border">
                            {browsing ? (
                                <>
                                    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border p-2">
                                        {forTab.length > 1 ? (
                                            <Select
                                                value={active}
                                                aria-label={t("files.storage")}
                                                className="h-7 w-full text-[12px] sm:w-40 sm:shrink-0"
                                                options={forTab.map((one) => ({
                                                    value: one.id,
                                                    label: one.name
                                                }))}
                                                onValueChange={(next) => {
                                                    setSourceId(next);
                                                    setPath("");
                                                }}
                                            />
                                        ) : null}
                                        <div className="relative min-w-0 flex-1 basis-32">
                                            <Search
                                                className="pointer-events-none absolute start-2 top-1/2 size-3.5 shrink-0 -translate-y-1/2 text-foreground-subtle"
                                                aria-hidden
                                            />
                                            <Input
                                                value={query}
                                                placeholder={t("files.search")}
                                                aria-label={t("files.search")}
                                                className="h-7 ps-7 text-[12px]"
                                                onChange={(event) => setQuery(event.target.value)}
                                            />
                                        </div>
                                        <Select
                                            value={kind}
                                            aria-label={t("files.onlyShow")}
                                            className="h-7 w-36 min-w-0 shrink text-[12px]"
                                            options={[
                                                { value: "", label: t("files.everything") },
                                                ...KINDS.map((one) => ({
                                                    value: one.id,
                                                    label: t(`files.kinds.${one.id}`)
                                                }))
                                            ]}
                                            onValueChange={setKind}
                                        />
                                        <ViewModeToggle
                                            mode={view}
                                            modes={VIEWS}
                                            onChoose={chooseView}
                                        />
                                    </div>

                                    {path && tab === "mine" && !query.trim() ? (
                                        <button
                                            type="button"
                                            className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1.5 text-start text-[12px] text-muted-foreground hover:text-foreground"
                                            onClick={() =>
                                                setPath(path.split("/").slice(0, -1).join("/"))
                                            }
                                        >
                                            <ArrowLeft className="size-3.5 shrink-0" aria-hidden />
                                            {path}
                                        </button>
                                    ) : null}

                                    <ul
                                        ref={listing}
                                        onKeyDown={onEntryKeys}
                                        className={cn(
                                            "min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain p-1",
                                            view === "grid" &&
                                                !loading &&
                                                shown.length > 0 &&
                                                "grid auto-rows-min grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] content-start gap-1"
                                        )}
                                    >
                                        {loading ? (
                                            <li className="flex items-center justify-center py-8 text-muted-foreground">
                                                <Loader2
                                                    className="size-4 shrink-0 animate-spin"
                                                    aria-hidden
                                                />
                                            </li>
                                        ) : shown.length === 0 ? (
                                            <li className="p-6">
                                                <EmptyState
                                                    icon={
                                                        <Folder
                                                            className="size-5 shrink-0"
                                                            aria-hidden
                                                        />
                                                    }
                                                    title={problem || t("files.nothing")}
                                                    description={
                                                        problem
                                                            ? t("files.tryOther")
                                                            : t("files.noMatch")
                                                    }
                                                />
                                            </li>
                                        ) : (
                                            shown.map((entry) => {
                                                const key = `${active}:${entry.path}`;
                                                const isDir = entry.kind === "dir";
                                                const isChosen = Boolean(chosen[key]);
                                                const press = {
                                                    type: "button" as const,
                                                    "data-picker-entry": "",
                                                    "aria-pressed": isDir ? undefined : isChosen,
                                                    title: entry.name,
                                                    onDoubleClick: () => {
                                                        if (isDir) setPath(entry.path);
                                                    },
                                                    onClick: () => {
                                                        if (isDir) {
                                                            setPath(entry.path);
                                                            setQuery("");
                                                            return;
                                                        }
                                                        toggle(entry);
                                                    }
                                                };
                                                const size = isDir
                                                    ? null
                                                    : readableSize(Number(entry.size) || 0);
                                                if (view === "grid") {
                                                    return (
                                                        <li key={key} className="min-w-0">
                                                            <button
                                                                {...press}
                                                                className={cn(
                                                                    "relative flex w-full min-w-0 flex-col items-center gap-1 rounded-lg border p-2 text-center",
                                                                    isChosen
                                                                        ? "border-primary/40 bg-primary/5"
                                                                        : "border-transparent hover:bg-card/60"
                                                                )}
                                                            >
                                                                <GridIcon
                                                                    connectionId={active}
                                                                    entry={entry}
                                                                />
                                                                <span className="w-full min-w-0 truncate text-[12px]">
                                                                    {entry.name}
                                                                </span>
                                                                <span className="h-4 text-[11px] text-foreground-subtle">
                                                                    {size}
                                                                </span>
                                                                {isChosen ? (
                                                                    <Check
                                                                        className="absolute end-1.5 top-1.5 size-3.5 shrink-0 text-primary"
                                                                        aria-hidden
                                                                    />
                                                                ) : null}
                                                            </button>
                                                        </li>
                                                    );
                                                }
                                                return (
                                                    <li key={key}>
                                                        <button
                                                            {...press}
                                                            className={cn(
                                                                "flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-[13px]",
                                                                isChosen
                                                                    ? "bg-card text-foreground"
                                                                    : "hover:bg-card/60"
                                                            )}
                                                        >
                                                            {isDir ? (
                                                                <Folder
                                                                    className="size-4 shrink-0 text-foreground-subtle"
                                                                    aria-hidden
                                                                />
                                                            ) : (
                                                                <FileIcon
                                                                    className="size-4 shrink-0 text-foreground-subtle"
                                                                    aria-hidden
                                                                />
                                                            )}
                                                            <span className="min-w-0 flex-1 truncate">
                                                                {entry.name}
                                                            </span>
                                                            {size === null ? null : (
                                                                <span className="shrink-0 text-[11px] text-foreground-subtle">
                                                                    {size}
                                                                </span>
                                                            )}
                                                            {isChosen ? (
                                                                <Check
                                                                    className="size-3.5 shrink-0 text-primary"
                                                                    aria-hidden
                                                                />
                                                            ) : null}
                                                        </button>
                                                    </li>
                                                );
                                            })
                                        )}
                                    </ul>
                                </>
                            ) : tab === "upload" ? (
                                // One control: the zone opens the file chooser when
                                // pressed and takes the files dropped on it.
                                <>
                                    <DropZone
                                        onChoose={() => file.current?.click()}
                                        onFiles={(files) => fromComputer(files)}
                                        activeClassName="border-primary bg-card"
                                        className="m-3 flex flex-1 flex-col items-center justify-center p-6 text-center"
                                    >
                                        <Upload
                                            className="size-6 shrink-0 text-foreground-subtle"
                                            aria-hidden
                                        />
                                        <span className="mt-2 block text-[13px] text-muted-foreground">
                                            {t("files.drop")}
                                        </span>
                                        <span className="mt-3 block text-[13px] font-medium text-primary">
                                            {t("files.choose")}
                                        </span>
                                    </DropZone>
                                    <input
                                        ref={file}
                                        type="file"
                                        accept={accept}
                                        multiple={multiple}
                                        className="hidden"
                                        onChange={(event) => fromComputer(event.target.files)}
                                    />
                                    {takesFolders ? (
                                        <>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="mx-3 mb-3 max-w-[calc(100%-1.5rem)] self-center"
                                                onClick={() => directory.current?.click()}
                                            >
                                                <FolderUp className="size-4 shrink-0" aria-hidden />
                                                <span className="min-w-0 truncate">
                                                    {t("files.chooseFolder")}
                                                </span>
                                            </Button>
                                            <input
                                                ref={directory}
                                                type="file"
                                                multiple
                                                className="hidden"
                                                data-picker-folder=""
                                                // Not in React's typings; the browsers that matter all read it.
                                                {...{ webkitdirectory: "" }}
                                                onChange={(event) =>
                                                    fromComputer(event.target.files)
                                                }
                                            />
                                        </>
                                    ) : null}
                                </>
                            ) : tab === "camera" && camera ? (
                                <CameraCapture
                                    kinds={kinds}
                                    phone={camera.phone}
                                    onFiles={(files) => fromComputer(files)}
                                />
                            ) : tab === "web" && webTypes.length > 0 ? (
                                <WebImageSearch
                                    types={webTypes}
                                    multiple={multiple}
                                    onPick={(picks) => {
                                        onPick(picks);
                                        onClose();
                                    }}
                                    onCancel={onClose}
                                />
                            ) : (
                                <div className="m-3 flex-1">
                                    <label className="block">
                                        <span className="mb-1 block text-[12px] text-muted-foreground">
                                            {t("files.address")}
                                        </span>
                                        <Input
                                            value={address}
                                            placeholder="https://example.com/report.pdf"
                                            aria-label={t("files.address")}
                                            onChange={(event) => setAddress(event.target.value)}
                                        />
                                    </label>
                                    <p className="mt-1 text-[12px] text-foreground-subtle">
                                        {t("files.addressHint")}
                                    </p>
                                    <Button
                                        className="mt-3"
                                        disabled={!/^https?:\/\/\S+$/i.test(address.trim())}
                                        onClick={() => {
                                            onPick([{ kind: "url", url: address.trim() }]);
                                            onClose();
                                        }}
                                    >
                                        {t("files.attachIt")}
                                    </Button>
                                </div>
                            )}
                        </div>
                    </div>

                    {browsing ? (
                        <div className="mt-3 flex shrink-0 items-center justify-between gap-2">
                            <span className="text-[12px] text-muted-foreground">
                                {picked === 0
                                    ? t("files.noneChosen")
                                    : t("files.chosen", { count: picked })}
                            </span>
                            <div className="flex items-center gap-2">
                                <Button variant="ghost" onClick={onClose}>
                                    {t("ui.cancel")}
                                </Button>
                                <Button disabled={picked === 0} onClick={done}>
                                    {t("files.attach")}
                                </Button>
                            </div>
                        </div>
                    ) : null}
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** A file size somebody can read. Not a locale format: the units are the same
 *  everywhere and the number is deliberately coarse. */
function readableSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
