"use client";

/**
 * Where a product's image is chosen: one search box over the photos the app
 * ships (filtered here, no request, so they answer the first letter typed),
 * then images from the web through Polaris's own image search, then this
 * device's files or camera.
 *
 * Every image comes from this server: the bundled photos from the app's own
 * bundle, web results through the guarded image proxy - so nothing is
 * hotlinked and the library works on a venue network with no internet. A tile
 * whose image fails to load is dropped from the results instead of showing a
 * broken square.
 */

import { TOUCH } from "./touch";
import { z } from "zod";
import { useHospitalityT } from "./i18n";
import { useEffect, useMemo, useState } from "react";
import { Camera, Globe, Loader2, Search } from "lucide-react";
import { libraryAddress, searchLibrary, LIBRARY_BASE, type LibraryImage } from "../model/image-library";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Input, Skeleton, cn } from "@polaris/ui";

/** How long typing settles before it asks the web. */
export const WEB_DEBOUNCE_MS = 350;
/** Shorter than this is too vague to be worth a web search. */
const WEB_MIN_LENGTH = 2;

/** The image search's answer, as far as this dialog reads it. */
const webPageSchema = z.object({
    results: z
        .array(
            z.object({
                id: z.string().max(60),
                title: z.string().max(300).catch(""),
                credit: z.object({ license: z.string().catch(""), creator: z.string().catch("") }).partial().catch({})
            })
        )
        .max(100)
});
type WebResult = z.infer<typeof webPageSchema>["results"][number];

const creditSchema = z.object({
    images: z.record(z.string(), z.object({ author: z.string().catch(""), license: z.string().catch("") }))
});
type Credits = z.infer<typeof creditSchema>["images"];

/** The dashboard's image proxy (`/api/picker/web-images/image`): the bytes of a
 *  result by its id, never by an address, fetched by the server. */
export function webThumbAddress(id: string, size: "thumb" | "full" = "thumb"): string {
    return `/api/picker/web-images/image?id=${encodeURIComponent(id)}&size=${size}`;
}

export function ImageLibraryDialog(props: {
    /** What the product is called so far: the search starts from it. */
    initialQuery: string;
    /** A bundled photo was chosen: its bytes, already square WebP. */
    onLibrary: (bytes: Blob) => void;
    /** A web image was chosen: its bytes, for the crop dialog. */
    onWeb: (bytes: Blob) => void;
    /** Choose from this device or take a photo. */
    onDevice: () => void;
    onClose: () => void;
    busy: boolean;
}) {
    const t = useHospitalityT();
    const [typed, setTyped] = useState(props.initialQuery);
    const [query, setQuery] = useState(props.initialQuery.trim());
    const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
    const [web, setWeb] = useState<{ state: "idle" | "loading" | "failed" | "done"; results: WebResult[] }>({ state: "idle", results: [] });
    const [attempt, setAttempt] = useState(0);
    const [taking, setTaking] = useState<string | null>(null);
    const [problem, setProblem] = useState("");
    const [credits, setCredits] = useState<Credits>({});

    const drop = (key: string) => setBroken((held) => new Set(held).add(key));

    useEffect(() => {
        const timer = setTimeout(() => setQuery(typed.trim()), WEB_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [typed]);

    // Who took each bundled photo, for its tooltip. Never waited on.
    useEffect(() => {
        let live = true;
        fetch(`${LIBRARY_BASE}manifest.json`)
            .then((answer) => (answer.ok ? answer.json() : null))
            .then((body) => {
                const parsed = creditSchema.safeParse(body);
                if (live && parsed.success) setCredits(parsed.data.images);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, []);

    useEffect(() => {
        if (query.length < WEB_MIN_LENGTH) {
            setWeb({ state: "idle", results: [] });
            return;
        }
        const controller = new AbortController();
        setWeb({ state: "loading", results: [] });
        fetch(`/api/picker/web-images?q=${encodeURIComponent(query)}&page=1&safe=1`, { signal: controller.signal })
            .then(async (answer) => {
                const parsed = webPageSchema.safeParse(answer.ok ? await answer.json() : null);
                setWeb(parsed.success ? { state: "done", results: parsed.data.results } : { state: "failed", results: [] });
            })
            .catch((caught: { name?: string }) => {
                if (caught.name !== "AbortError") setWeb({ state: "failed", results: [] });
            });
        return () => controller.abort();
    }, [query, attempt]);

    const nameOf = (image: LibraryImage) => t(`library.items.${image.id}` as Parameters<typeof t>[0]);
    const categoryOf = (category: LibraryImage["category"]) => t(`library.categories.${category}` as Parameters<typeof t>[0]);
    const library = useMemo(
        () => searchLibrary(typed, nameOf, categoryOf).filter((image) => !broken.has(`lib:${image.id}`)),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [typed, broken]
    );
    const webShown = web.results.filter((one) => !broken.has(`web:${one.id}`));

    const take = (key: string, address: string, then: (bytes: Blob) => void) => {
        if (taking || props.busy) return;
        setTaking(key);
        setProblem("");
        fetch(address)
            .then(async (answer) => {
                const bytes = answer.ok ? await answer.blob() : null;
                if (!bytes || !bytes.type.startsWith("image/")) throw new Error("unfetched");
                then(bytes);
            })
            .catch(() => {
                drop(key);
                setProblem(t("picture.fetchFailed"));
            })
            .finally(() => setTaking(null));
    };

    const tile = "relative block aspect-square w-full min-h-11 overflow-hidden rounded-md border border-border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90vh] flex-col gap-3 overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("picture.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <div className="relative min-w-0 flex-1 basis-48">
                        <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 shrink-0 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            type="search"
                            value={typed}
                            maxLength={200}
                            autoFocus
                            enterKeyHint="search"
                            aria-label={t("picture.search")}
                            placeholder={t("picture.search")}
                            className="ps-9"
                            onChange={(event) => setTyped(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                    event.preventDefault();
                                    setQuery(typed.trim());
                                }
                            }}
                        />
                    </div>
                    <Button type="button" variant="outline" className="shrink-0" onClick={props.onDevice}>
                        <Camera aria-hidden className="shrink-0" /> {t("picture.device")}
                    </Button>
                </div>
                {problem ? (
                    <p role="alert" className="text-sm text-destructive">
                        {problem}
                    </p>
                ) : null}
                <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain pe-1">
                    <section aria-labelledby="library-heading" className="flex flex-col gap-2">
                        <h3 id="library-heading" className="text-sm font-medium">
                            {t("picture.library")}
                        </h3>
                        {library.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("picture.libraryNone")}</p>
                        ) : (
                            <ul className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2" data-testid="library-results">
                                {library.map((image) => {
                                    const name = nameOf(image);
                                    const credit = credits[image.id];
                                    const key = `lib:${image.id}`;
                                    return (
                                        <li key={image.id} className="min-w-0">
                                            <button
                                                type="button"
                                                className="flex w-full min-w-0 flex-col gap-1 text-start"
                                                title={credit ? `${name} - ${t("picture.credit", { author: credit.author, license: credit.license })}` : name}
                                                aria-label={name}
                                                disabled={props.busy}
                                                onClick={() => take(key, libraryAddress(image), props.onLibrary)}
                                            >
                                                <span className={tile}>
                                                    <img
                                                        src={libraryAddress(image)}
                                                        alt=""
                                                        loading="lazy"
                                                        decoding="async"
                                                        className="size-full object-cover"
                                                        onError={() => drop(key)}
                                                    />
                                                    {taking === key ? <Busy /> : null}
                                                </span>
                                                <span className="min-w-0 truncate text-xs" title={name}>{name}</span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </section>

                    <section aria-labelledby="web-heading" aria-busy={web.state === "loading"} className="flex flex-col gap-2">
                        <h3 id="web-heading" className="flex items-center gap-1.5 text-sm font-medium">
                            <Globe aria-hidden className="size-4 shrink-0" /> {t("picture.web")}
                        </h3>
                        {web.state === "idle" ? <p className="text-sm text-muted-foreground">{t("picture.webHint")}</p> : null}
                        {web.state === "failed" ? (
                            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                                <span className="min-w-0">{t("picture.webFailed")}</span>
                                <Button type="button" size="sm" variant="ghost" className={TOUCH} onClick={() => setAttempt((n) => n + 1)}>
                                    {t("picture.retry")}
                                </Button>
                            </div>
                        ) : null}
                        {web.state === "done" && webShown.length === 0 ? <p className="text-sm text-muted-foreground">{t("picture.webNone")}</p> : null}
                        {web.state === "loading" || webShown.length > 0 ? (
                            <ul className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2" data-testid="web-results">
                                {web.state === "loading"
                                    ? Array.from({ length: 8 }, (_, index) => (
                                          <li key={index} aria-hidden data-testid="web-skeleton">
                                              <Skeleton className="aspect-square w-full" />
                                          </li>
                                      ))
                                    : webShown.map((one) => {
                                          const key = `web:${one.id}`;
                                          const label = one.title || t("picture.untitled");
                                          const license = one.credit.license ?? "";
                                          return (
                                              <li key={one.id} className="min-w-0">
                                                  <button
                                                      type="button"
                                                      className={cn(tile, "block")}
                                                      title={[label, one.credit.creator, license].filter(Boolean).join(" - ")}
                                                      aria-label={license ? `${label} - ${license}` : label}
                                                      disabled={props.busy}
                                                      onClick={() => take(key, webThumbAddress(one.id, "full"), props.onWeb)}
                                                  >
                                                      <img
                                                          src={webThumbAddress(one.id)}
                                                          alt=""
                                                          loading="lazy"
                                                          decoding="async"
                                                          className="size-full object-cover"
                                                          onError={() => drop(key)}
                                                      />
                                                      {taking === key ? <Busy /> : null}
                                                  </button>
                                              </li>
                                          );
                                      })}
                            </ul>
                        ) : null}
                    </section>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function Busy() {
    return (
        <span className="absolute inset-0 flex items-center justify-center bg-background/60">
            <Loader2 aria-hidden className="size-5 shrink-0 animate-spin" />
        </span>
    );
}
