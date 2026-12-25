"use client";

/**
 * Add connection: pick what to connect, then how - the "add an integration"
 * flow Places' Connect a device uses, with the same catalog and the same cards
 * (`CatalogList`, `ChoiceCard` in @polaris/ui).
 *
 * Anthropic offers a key and an agent account, xAI a key and a SuperGrok sign-in,
 * Bedrock a cloud account, Cursor its own sign-in - one catalog for all of
 * them, grouped by who makes it and narrowed by what kind of thing it is.
 *
 * It paints at once. The plans, clouds and agents are already on the page, and
 * the providers the table names are too; the rest of the provider catalog
 * (thousands, paged by the server) arrives into its own region under them, and
 * a page already read in this tab is drawn from memory while it is asked again.
 * Typing filters what is on screen through a deferred value, so a keystroke
 * never waits on the list, and the server is asked once the typing settles.
 */

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { IntegrationLogo } from "@/components/logos";
import type { ProviderReader } from "./provider-select";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import type { ProviderRow } from "@/lib/agents/model-key-providers";
import {
    useConnectionHub,
    vendorKey,
    type ConnectionMethod,
    type ConnectionOption
} from "./connection-hub";
import {
    Button,
    CatalogList,
    CatalogPicked,
    ChoiceCard,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    foldSearch,
    SearchField,
    SegmentedControl,
    Skeleton,
    type CatalogEntry
} from "@polaris/ui";

/** One way into one group, with the provider row a key opens on. */
interface Way {
    option: ConnectionOption;
    row?: ProviderRow;
}

/** Everything one maker offers. */
export interface ConnectionGroup {
    key: string;
    name: string;
    logo: string;
    ways: Way[];
}

/** The order ways are offered in: the plan somebody already pays for first. */
const METHOD_ORDER: readonly ConnectionMethod[] = ["login", "account", "home", "cloud", "key"];

/** The catalog's filters, as Places and Home Assistant split theirs. */
export type ConnectionCategory = "all" | "providers" | "subscriptions" | "clouds" | "agents";
const CATEGORIES: readonly ConnectionCategory[] = [
    "all",
    "providers",
    "subscriptions",
    "clouds",
    "agents"
];
const CATEGORY_OF: Record<ConnectionMethod, ConnectionCategory> = {
    key: "providers",
    custom: "providers",
    login: "subscriptions",
    account: "subscriptions",
    cloud: "clouds",
    home: "agents"
};

type KindFilter = "all" | "lab" | "host" | "gateway" | "listed" | "custom";
const KINDS: readonly KindFilter[] = ["all", "lab", "host", "gateway", "listed", "custom"];
type FreeFilter = "all" | "any";

/** The keys a maker's or product's name is matched by: as written, and without a trailing word "AI" ("Mistral AI", never "OpenAI"). */
function nameKeys(name: string): string[] {
    const key = vendorKey(name);
    const bare = vendorKey(name.replace(/\s+AI\s*$/i, ""));
    return key ? [...new Set([key, bare].filter(Boolean))] : [];
}

/**
 * Group the hub's ways and the catalog's providers by maker. A provider row is
 * grouped under its own slug, a sign-in or cloud under the slug it opens, and an
 * agent account under the provider whose name matches its vendor - so a Claude
 * subscription sits beside the Anthropic key. Pure.
 */
export function groupConnections(
    options: readonly ConnectionOption[],
    rows: readonly ProviderRow[]
): ConnectionGroup[] {
    const groups = new Map<string, ConnectionGroup>();
    const byVendor = new Map<string, string>();
    const add = (key: string, name: string, logo: string, way: Way) => {
        const group = groups.get(key) ?? { key, name, logo, ways: [] };
        if (
            !group.ways.some(
                (one) =>
                    one.option.method === way.option.method && one.option.slug === way.option.slug
            )
        )
            group.ways.push(way);
        groups.set(key, group);
        for (const name of nameKeys(group.name)) byVendor.set(name, key);
    };
    for (const row of rows) {
        add(row.slug, row.name, row.slug, {
            option: {
                method: "key",
                slug: row.slug,
                name: row.name,
                vendor: row.name,
                aliases: row.aliases
            },
            row
        });
    }
    for (const option of options.filter(
        (one) => one.method === "login" || one.method === "cloud"
    )) {
        const into = groups.get(option.slug);
        add(option.slug, into?.name ?? option.name, option.slug, { option });
    }
    for (const option of options.filter(
        (one) => one.method === "account" || one.method === "home"
    )) {
        const vendor = vendorKey(option.vendor);
        // The maker's name, else the product the account signs in to: GitHub's
        // Copilot account belongs with the "GitHub Copilot" provider, and
        // "Mistral AI" with "Mistral".
        const into = [option.vendor, ...(option.aliases ?? [])]
            .flatMap(nameKeys)
            .map((name) => byVendor.get(name))
            .find(Boolean);
        if (into) add(into, groups.get(into)!.name, groups.get(into)!.logo, { option });
        // No provider of that name: the maker's ways still sit together, under
        // the maker - GitHub's plan and its token are one entry with two ways
        // in, not two entries that look like duplicates.
        else if (vendor) add(`vendor:${vendor}`, option.vendor.trim(), vendor, { option });
        else
            add(`${option.method}:${option.slug}`, option.name, option.logo ?? option.slug, {
                option
            });
    }
    // A maker with one way in is named and drawn as that way: "Cursor", not
    // the company behind it. When the way is one of the maker's own products
    // ("MiniMax Code" by MiniMax) it is still drawn so, but keeps the maker's name,
    // the name it has once the maker's key row is listed beside it, so the
    // entry does not change name while the catalog is still answering.
    for (const group of groups.values()) {
        const only = group.ways[0]?.option;
        if (!group.key.startsWith("vendor:") || group.ways.length !== 1 || !only) continue;
        group.logo = only.logo ?? only.slug;
        if (vendorKey(familyName(only.name)) !== vendorKey(only.vendor)) group.name = only.name;
    }
    const merged = mergeFamilies([...groups.values()]);
    for (const group of merged)
        group.ways.sort(
            (a, b) => METHOD_ORDER.indexOf(a.option.method) - METHOD_ORDER.indexOf(b.option.method)
        );
    return merged;
}

/** A plan or edition word a product name ends with: "Coding Plan", "Token
 *  Plan", "For Coding", "Code", "Go", "Zen". */
const PLAN_SUFFIX =
    /\s+(?:(?:coding|token|step|code)\s+plan|for\s+coding|coding|code|go|zen|pro)$/i;

/**
 * The product family a provider, plan or agent name belongs to, written as
 * the family is: the name without its region in brackets and without trailing
 * plan words. "MiniMax Token Plan (minimax.cn)" is "MiniMax", "OpenCode Go" is
 * "OpenCode", "Kimi For Coding (kimi.ai)" is "Kimi". Pure.
 */
export function familyName(name: string): string {
    let base = name
        .replace(/\s*\([^)]*\)/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    for (;;) {
        const next = base.replace(PLAN_SUFFIX, "").trim();
        if (next === base || !next) break;
        base = next;
    }
    return base || name.trim();
}

/** The keys a name joins a family by: its family, and the name itself folded,
 *  so "Command Code" meets "CommandCode". Pure. */
function familyKeys(name: string): string[] {
    return [
        ...new Set(
            [vendorKey(familyName(name).replace(/\s+AI$/i, "")), vendorKey(name)].filter(Boolean)
        )
    ];
}

/**
 * One entry per product family: a maker's plans, editions and regions listed
 * as separate providers ("OpenCode Zen" and "OpenCode Go", "MiniMax" and its
 * Token Plan, a Coding Plan beside its maker's key) become one entry whose
 * ways in are each of them. Only how they are listed: every way keeps its own
 * slug, so what a key is stored under and how a run is routed do not change.
 * A family of one is left exactly as it was. Pure.
 */
export function mergeFamilies(groups: readonly ConnectionGroup[]): ConnectionGroup[] {
    const parent = groups.map((_, index) => index);
    const root = (index: number): number =>
        parent[index] === index ? index : (parent[index] = root(parent[index]!));
    const owner = new Map<string, number>();
    groups.forEach((group, index) => {
        for (const key of familyKeys(group.name)) {
            const seen = owner.get(key);
            if (seen === undefined) owner.set(key, index);
            else parent[root(index)] = root(seen);
        }
    });
    const families = new Map<number, ConnectionGroup[]>();
    groups.forEach((group, index) => {
        const members = families.get(root(index)) ?? [];
        members.push(group);
        families.set(root(index), members);
    });
    return [...families.values()].map((members) => {
        if (members.length === 1) return members[0]!;
        // Named and drawn as the plain product where one is listed ("OpenCode",
        // "MiniMax (minimax.io)"), else as the family of the first.
        const plain =
            members.find((one) => familyName(one.name) === one.name.trim()) ??
            members.find(
                (one) => !PLAN_SUFFIX.test(one.name.replace(/\s*\([^)]*\)/g, "").trim())
            ) ??
            members[0]!;
        const ways: Way[] = [];
        for (const way of members.flatMap((one) => one.ways))
            if (
                !ways.some(
                    (one) =>
                        one.option.method === way.option.method &&
                        one.option.slug === way.option.slug
                )
            )
                ways.push(way);
        return { key: members[0]!.key, name: familyName(plain.name), logo: plain.logo, ways };
    });
}

/**
 * The lines under an entry's name: the ways in that go by another name than
 * the entry ("MiniMax Code" under MiniMax), so a search for one still shows it
 * once it sits inside its maker's entry, then the note for a one-at-a-time way.
 * Pure.
 */
export function entryLines(group: ConnectionGroup, singleNote: string): string[] | undefined {
    const title = vendorKey(group.name);
    const named = [
        ...new Set(
            group.ways
                .map((one) => one.option.name.trim())
                .filter((name) => name && vendorKey(name) !== title)
        )
    ];
    const lines = [
        ...(named.length > 0 ? [named.join(", ")] : []),
        ...(group.ways.some((one) => one.option.single) ? [singleNote] : [])
    ];
    return lines.length > 0 ? lines : undefined;
}

/**
 * An entry as a search shows it. A way in found by its own name keeps that
 * name over the entry's when the maker's does not match: "chatgpt" shows the
 * ChatGPT plan before and after the catalog files it under OpenAI, instead of
 * turning into an entry that does not say what was typed. The maker's other
 * ways stay listed under it (`entryLines`). Pure.
 */
export function namedForSearch(group: ConnectionGroup, query: string): ConnectionGroup {
    const matches = (name: string) =>
        matchesConnection({ method: "key", slug: "", name, vendor: "" }, query);
    if (!query.trim() || matches(group.name)) return group;
    const found = group.ways.find((way) => matches(way.option.name))?.option;
    return found ? { ...group, name: found.name, logo: found.logo ?? found.slug } : group;
}

/**
 * Entries with something besides a key come first - there are a handful of
 * them, and they are what somebody is most often here for - in the order the
 * page offers those ways, so the catalog answering only adds entries around
 * them and never reshuffles them. The rest keep their order. Pure.
 */
export function arrangeGroups(
    groups: readonly ConnectionGroup[],
    options: readonly ConnectionOption[]
): ConnectionGroup[] {
    const offered = new Map(options.map((one, index) => [`${one.method}:${one.slug}`, index]));
    const rank = (group: ConnectionGroup) =>
        Math.min(
            Number.MAX_SAFE_INTEGER,
            ...group.ways
                .filter((way) => way.option.method !== "key")
                .map((way) => offered.get(`${way.option.method}:${way.option.slug}`) ?? Infinity)
        );
    return [...groups].sort((a, b) => rank(a) - rank(b));
}

/**
 * The provider rows that are not also an account or home option. An agent's
 * sign-in is listed twice by the page - as a provider row for the keys table
 * and as the account/home way Add connection offers - and the second one is the
 * way: the row would otherwise stand as a loose entry beside its maker's group.
 * One slug is one way. Pure.
 */
export function withoutWayRows(
    options: readonly ConnectionOption[],
    rows: readonly ProviderRow[]
): ProviderRow[] {
    const ways = new Set(
        options
            .filter((one) => one.method === "account" || one.method === "home")
            .map((one) => one.slug)
    );
    return rows.filter((row) => !ways.has(row.slug));
}

/** Whether a typed search finds a way: every word somewhere in its names, case
 *  and accents aside, as the Places catalog matches. Pure. */
export function matchesConnection(option: ConnectionOption, query: string): boolean {
    const words = foldSearch(query).split(/\s+/).filter(Boolean);
    if (words.length === 0) return true;
    const haystack = foldSearch([option.name, option.vendor, ...(option.aliases ?? [])].join(" "));
    const compact = haystack.replace(/[^\p{L}\p{N}]/gu, "");
    return words.every((word) => {
        const typed = word
            .replace(/^https?:\/\//, "")
            .replace(/^www\./, "")
            .replace(/\/+$/, "");
        const bare = typed.replace(/[^\p{L}\p{N}]/gu, "");
        return haystack.includes(typed) || (bare.length > 0 && compact.includes(bare));
    });
}

/** Whether a search reads as an address rather than a name: it has a scheme,
 *  a dot inside a word, or a slash. Pure. */
export function looksLikeAddress(query: string): boolean {
    const typed = query.trim();
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) || /^[^\s/]+\.[a-z]{2,}(?:[:/]|$)/i.test(typed);
}

/** Whether a group has a way of the category picked. Pure. */
export function inCategory(group: ConnectionGroup, category: ConnectionCategory): boolean {
    return (
        category === "all" || group.ways.some((way) => CATEGORY_OF[way.option.method] === category)
    );
}

/** Pages of the provider catalog read in this tab, by query and filter, so
 *  reopening the dialog or going back to a filter draws at once. */
const pageCache = new Map<string, { items: ProviderRow[]; next: string | null }>();
const CACHE_LIMIT = 50;

function remember(key: string, page: { items: ProviderRow[]; next: string | null }) {
    pageCache.delete(key);
    pageCache.set(key, page);
    if (pageCache.size > CACHE_LIMIT) pageCache.delete(pageCache.keys().next().value!);
}

/** Drops every page read so far, so each test starts from an empty tab. */
export function forgetProviderPages() {
    pageCache.clear();
}

export function AddConnectionDialog({
    searchProviders,
    providers,
    onClose
}: {
    /** The key catalog, paged from the server. */
    searchProviders?: ProviderReader;
    /** The rows the table already knows, drawn before the catalog answers. */
    providers: readonly ProviderRow[];
    onClose: () => void;
}) {
    const t = useTranslations("components");
    const hub = useConnectionHub();
    const [query, setQuery] = useState("");
    const typed = useDeferredValue(query);
    const [category, setCategory] = useState<ConnectionCategory>("all");
    const [kind, setKind] = useState<KindFilter>("all");
    const [free, setFree] = useState<FreeFilter>("all");
    // The kind and cost filters are the provider catalog's, so only that
    // category applies them.
    const providerKind = category === "providers" ? kind : "all";
    const providerFree = category === "providers" ? free : "all";
    const scope = `${typed.trim()}|${providerKind}|${providerFree}`;
    const [page, setPage] = useState(() => pageCache.get(scope) ?? null);
    const [pageScope, setPageScope] = useState(scope);
    const [loading, setLoading] = useState(Boolean(searchProviders));
    const [failed, setFailed] = useState(false);
    const [chosen, setChosen] = useState<ConnectionGroup | null>(null);
    const [way, setWay] = useState<Way | null>(null);
    const wantsProviders = category === "all" || category === "providers";
    const filtered = providerKind !== "all" || providerFree !== "all";

    if (pageScope !== scope) {
        setPageScope(scope);
        setPage(pageCache.get(scope) ?? null);
    }

    // The catalog, asked once typing settles; whatever this tab already read
    // for the same search stays on screen meanwhile.
    useEffect(() => {
        if (!searchProviders || !wantsProviders) return;
        let live = true;
        const [text, k, f] = scope.split("|");
        const timer = setTimeout(
            () => {
                setLoading(true);
                setFailed(false);
                searchProviders({
                    query: text,
                    kind: k === "all" ? null : k,
                    free: f === "all" ? null : f
                })
                    .then((answer) => {
                        if (!live) return;
                        if ("error" in answer) {
                            setFailed(true);
                            return;
                        }
                        remember(scope, answer);
                        setPage(answer);
                    })
                    .catch(() => {
                        if (live) setFailed(true);
                    })
                    .finally(() => {
                        if (live) setLoading(false);
                    });
            },
            pageCache.has(scope) ? 0 : 200
        );
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [scope, searchProviders, wantsProviders]);

    const [paging, setPaging] = useState(false);
    const [pagingFailed, setPagingFailed] = useState(false);
    const pagingNow = useRef(false);

    // The next page, asked for when the end of the list scrolls into view. One
    // request at a time: the sentinel can fire again before an answer lands.
    async function more() {
        if (!searchProviders || !page?.next || pagingNow.current) return;
        pagingNow.current = true;
        setPaging(true);
        setPagingFailed(false);
        const asked = scope;
        const [text, k, f] = asked.split("|");
        const answer = await searchProviders({
            query: text,
            cursor: page.next,
            kind: k === "all" ? null : k,
            free: f === "all" ? null : f
        }).catch(() => null);
        pagingNow.current = false;
        setPaging(false);
        if (!answer || "error" in answer) {
            setPagingFailed(true);
            return;
        }
        const merged = { items: [...page.items, ...answer.items], next: answer.next };
        remember(asked, merged);
        // An answer for a search nobody is looking at any more stays in the
        // cache and off the screen.
        if (asked === latestScope.current) setPage(merged);
    }
    const latestScope = useRef(scope);
    latestScope.current = scope;

    const options = hub?.options;
    // The rows known before the catalog answers: the table's own, narrowed
    // here; the catalog's narrowing is the server's.
    const rows = useMemo(() => {
        if (!wantsProviders) return [];
        const known = filtered
            ? []
            : withoutWayRows(options ?? [], providers).filter((row) =>
                  matchesConnection(
                      {
                          method: "key",
                          slug: row.slug,
                          name: row.name,
                          vendor: row.name,
                          aliases: row.aliases
                      },
                      typed
                  )
              );
        const seen = new Set(known.map((row) => row.slug));
        return [
            ...known,
            ...withoutWayRows(options ?? [], page?.items ?? []).filter((row) => !seen.has(row.slug))
        ];
    }, [wantsProviders, filtered, providers, typed, page, options]);

    const groups = useMemo(() => {
        const matching = filtered
            ? []
            : (options ?? []).filter((option) => matchesConnection(option, typed));
        const found = groupConnections(matching, rows).filter((group) =>
            inCategory(group, category)
        );
        return arrangeGroups(found, options ?? []).map((group) => namedForSearch(group, typed));
    }, [options, typed, rows, category, filtered]);

    const entries = useMemo<CatalogEntry[]>(
        () =>
            groups.map((group) => ({
                key: group.key,
                logo: (
                    <IntegrationLogo
                        slug={group.logo}
                        name={group.name}
                        className="size-6 shrink-0 object-contain"
                    />
                ),
                title: group.name,
                lines: entryLines(group, t("modelKeys.connect.single")),
                tags: [
                    ...new Set(
                        group.ways.map((one) => t(`modelKeys.connect.short.${one.option.method}`))
                    )
                ]
            })),
        [groups, t]
    );
    const byKey = useMemo(() => new Map(groups.map((group) => [group.key, group])), [groups]);

    // A provider nobody listed, added by its address: offered to whoever may
    // add providers (the flow is only registered for them). First, where it
    // is found without scrolling a paged catalog; after the matches when a
    // name is being searched for.
    const custom = (options ?? []).find((option) => option.method === "custom");
    const offerCustom =
        Boolean(custom) &&
        wantsProviders &&
        providerFree === "all" &&
        (providerKind === "all" || providerKind === "custom");
    const address = looksLikeAddress(typed);
    const listed = useMemo<CatalogEntry[]>(() => {
        if (!offerCustom) return entries;
        const entry: CatalogEntry = {
            key: CUSTOM_KEY,
            logo: (
                <span className="flex size-6 shrink-0 items-center justify-center rounded border border-dashed">
                    <Plus className="size-4" aria-hidden="true" />
                </span>
            ),
            title: t("modelKeys.connect.custom.title"),
            lines: [
                address
                    ? t("modelKeys.connect.custom.typed", { address: typed.trim() })
                    : t("modelKeys.connect.custom.hint")
            ],
            tags: [t("modelKeys.connect.short.custom")]
        };
        return address || !typed.trim() ? [entry, ...entries] : [...entries, entry];
    }, [offerCustom, entries, address, typed, t]);

    function start(picked: Way) {
        onClose();
        hub?.open(picked.option.method, picked.option.slug, picked.row);
    }

    function pick(key: string) {
        if (key === CUSTOM_KEY) {
            onClose();
            hub?.open("custom", address ? typed.trim() : undefined);
            return;
        }
        const group = byKey.get(key);
        if (!group) return;
        // Even a maker with one way in gets the picked step, as Places draws it:
        // what was picked, a Change back to the list, and what happens next.
        setChosen(group);
        setWay(group.ways[0]!);
    }

    const waiting = wantsProviders && Boolean(searchProviders) && loading && !page;

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="flex max-h-[85vh] w-full max-w-xl flex-col gap-3 overflow-hidden">
                <DialogHeader>
                    <DialogTitle>
                        {chosen
                            ? t("modelKeys.connect.howTitle", { name: chosen.name })
                            : t("modelKeys.connect.title")}
                    </DialogTitle>
                    <DialogDescription>
                        {chosen ? t("modelKeys.connect.howHint") : t("modelKeys.connect.hint")}
                    </DialogDescription>
                </DialogHeader>
                {chosen ? (
                    <>
                        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain">
                            <CatalogPicked
                                logo={
                                    <IntegrationLogo
                                        slug={chosen.logo}
                                        name={chosen.name}
                                        className="size-6 shrink-0 object-contain"
                                    />
                                }
                                title={chosen.name}
                                lines={[
                                    [
                                        ...new Set(
                                            chosen.ways.map((one) =>
                                                t(`modelKeys.connect.short.${one.option.method}`)
                                            )
                                        )
                                    ].join(", ")
                                ]}
                                action={
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => setChosen(null)}
                                    >
                                        {t("modelKeys.connect.change")}
                                    </Button>
                                }
                            />
                            <div className="flex flex-col gap-1.5">
                                <span className="text-xs text-muted-foreground">
                                    {t("modelKeys.connect.how")}
                                </span>
                                <div className="flex flex-col gap-2">
                                    {chosen.ways.map((one) => (
                                        <ChoiceCard
                                            key={`${one.option.method}:${one.option.slug}`}
                                            selected={one === way}
                                            onSelect={() => setWay(one)}
                                            logo={
                                                <IntegrationLogo
                                                    slug={one.option.logo ?? one.option.slug}
                                                    name={one.option.name}
                                                    className="size-4 shrink-0 object-contain"
                                                />
                                            }
                                            title={
                                                <span className="min-w-0 truncate">
                                                    {wayLabel(t, one)}
                                                </span>
                                            }
                                            summary={
                                                one.option.single
                                                    ? t("modelKeys.connect.single")
                                                    : t(
                                                          `modelKeys.connect.methods.${one.option.method}`
                                                      )
                                            }
                                        />
                                    ))}
                                </div>
                            </div>
                        </div>
                        <DialogFooter>
                            <Button variant="ghost" onClick={onClose}>
                                {t("modelKeys.cancel")}
                            </Button>
                            <Button disabled={!way} onClick={() => way && start(way)}>
                                {t("modelKeys.connect.continue")}
                            </Button>
                        </DialogFooter>
                    </>
                ) : (
                    <div className="flex min-h-0 flex-1 flex-col gap-2">
                        <SearchField
                            autoFocus
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key !== "Enter" || !listed[0]) return;
                                event.preventDefault();
                                pick(listed[0].key);
                            }}
                            placeholder={t("modelKeys.connect.search")}
                            aria-label={t("modelKeys.connect.search")}
                            maxLength={200}
                        />
                        {/* shrink-0: a scrolling box has no minimum height, so
                            the list under it squeezed the filters to a sliver. */}
                        <div className="min-w-0 max-w-full shrink-0 overflow-x-auto">
                            <SegmentedControl<ConnectionCategory>
                                size="sm"
                                value={category}
                                onValueChange={setCategory}
                                aria-label={t("modelKeys.connect.categoryLabel")}
                                options={CATEGORIES.map((value) => ({
                                    value,
                                    label: t(`modelKeys.connect.categories.${value}`)
                                }))}
                            />
                        </div>
                        {category === "providers" ? (
                            <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2">
                                <div className="min-w-0 max-w-full overflow-x-auto">
                                    <SegmentedControl<KindFilter>
                                        size="sm"
                                        value={kind}
                                        onValueChange={setKind}
                                        aria-label={t("providerSelect.kindLabel")}
                                        options={KINDS.map((value) => ({
                                            value,
                                            label: t(`providerSelect.kind.${value}`)
                                        }))}
                                    />
                                </div>
                                <SegmentedControl<FreeFilter>
                                    size="sm"
                                    value={free}
                                    onValueChange={setFree}
                                    aria-label={t("providerSelect.freeLabel")}
                                    options={[
                                        { value: "all", label: t("providerSelect.kind.all") },
                                        { value: "any", label: t("providerSelect.freeOnly") }
                                    ]}
                                />
                            </div>
                        ) : null}
                        <CatalogList
                            label={t("modelKeys.connect.title")}
                            className="flex-1"
                            entries={listed}
                            onPick={pick}
                            empty={
                                waiting
                                    ? undefined
                                    : failed && wantsProviders
                                      ? t("modelKeys.connect.failed")
                                      : t("modelKeys.connect.none")
                            }
                            footer={
                                waiting ? (
                                    <div
                                        aria-label={t("modelKeys.connect.loading")}
                                        className="flex flex-col gap-1 px-2 py-2"
                                    >
                                        {[0, 1, 2, 3].map((index) => (
                                            <div
                                                key={index}
                                                className="flex items-center gap-3 py-1"
                                            >
                                                <Skeleton className="size-6 shrink-0 rounded" />
                                                <Skeleton className="h-4 w-40" />
                                            </div>
                                        ))}
                                    </div>
                                ) : page?.next && wantsProviders ? (
                                    <PageSentinel
                                        seen={page.items.length}
                                        paging={paging}
                                        failed={pagingFailed}
                                        onReach={() => void more()}
                                        onRetry={() => void more()}
                                        loadingLabel={t("modelKeys.connect.loadingMore")}
                                        failedLabel={t("modelKeys.connect.moreFailed")}
                                        retryLabel={t("modelKeys.connect.retry")}
                                    />
                                ) : null
                            }
                        />
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}

/** The catalog key of the Custom entry: no group's key starts this way. */
const CUSTOM_KEY = "method:custom";

function wayLabel(t: NamespaceTranslator<"components">, one: Way): string {
    switch (one.option.method) {
        case "key":
            return t("modelKeys.connect.ways.key", { name: one.option.name });
        case "login":
        // The agent's own login on the sessions' machine: "Sign in with Cursor",
        // beside "Cursor API key", rather than two rows both called Cursor.
        case "home":
            return t("modelKeys.connect.ways.login", { name: one.option.name });
        case "cloud":
            return t("modelKeys.connect.ways.cloud", { name: one.option.name });
        default:
            return one.option.name;
    }
}

/** The end of a paged list: asks for the next page when it scrolls into view,
 *  shows a skeleton row meanwhile, and a retry when the request failed. It
 *  observes again after every page (`seen`), so a sentinel still in view after
 *  a short page asks for the one after it. */
function PageSentinel({
    seen,
    paging,
    failed,
    onReach,
    onRetry,
    loadingLabel,
    failedLabel,
    retryLabel
}: {
    seen: number;
    paging: boolean;
    failed: boolean;
    onReach: () => void;
    onRetry: () => void;
    loadingLabel: string;
    failedLabel: string;
    retryLabel: string;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const reach = useRef(onReach);
    reach.current = onReach;
    useEffect(() => {
        const node = ref.current;
        if (!node || failed || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver(
            (hits) => hits.some((hit) => hit.isIntersecting) && reach.current(),
            {
                rootMargin: "200px 0px"
            }
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [seen, failed]);
    return (
        <div ref={ref} className="flex flex-col gap-1 px-2 py-1">
            {failed ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 py-1 text-sm text-muted-foreground">
                    <span className="min-w-0">{failedLabel}</span>
                    <Button variant="ghost" size="sm" onClick={onRetry}>
                        {retryLabel}
                    </Button>
                </div>
            ) : (
                <div
                    aria-label={loadingLabel}
                    aria-busy={paging}
                    className="flex items-center gap-3 py-1"
                >
                    <Skeleton className="size-6 shrink-0 rounded" />
                    <Skeleton className="h-4 w-40" />
                </div>
            )}
        </div>
    );
}
