"use client";

/**
 * The one field for choosing people and organizations by typing, wherever
 * something goes to "somebody": a transfer, a share, a grant, a list of who may
 * use something.
 *
 * Three modes, one look and one keyboard:
 *
 * - `single` (the default): one person or organization, drawn as a chip once
 *   picked. Options the action always allows (the caller's own account) sit at
 *   the top and are one click.
 * - `multiple`: people picked become chips above the field, because the
 *   question at the end is "who did I pick", and answering it by scrolling a
 *   list looking for ticks is the failure this shape avoids.
 * - `text`: the field stores what the server matches on later - a username or
 *   an email address - so it stays a text field: an address with no account
 *   behind it yet is still a valid thing to type where a field invites
 *   somebody. Picking a suggestion writes its identity into the field (several,
 *   comma separated, with `multiple`), and typing "@" opens the list the way it
 *   does in a description. Uncontrolled by default, for forms read through
 *   FormData; picking fires the same input event a keystroke would.
 *
 * **It lists nobody.** An empty box asks nothing: a picker that fills itself
 * with everybody on the instance the moment it opens is a user directory, and
 * nobody signed up to be in one. Who may be offered is the caller's `search` (a
 * server action that knows the permission); this only draws the answer. An
 * entry the action refuses comes back with `unavailable` and is shown disabled
 * with that reason, never offered and then refused.
 *
 * The list is a portaled popover anchored to the field, so a dialog's scroll
 * container never clips it, and it flips and shifts to stay on screen.
 * Arrow keys move, Enter picks, Escape closes.
 */

import Fuse from "fuse.js";
import { Avatar } from "@/components/avatar";
import { runAction } from "@/lib/run-action";
import { TOKEN_SEPARATOR, tokenAt } from "@/lib/token-field";
import { Building2, Loader2, Search, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { searchAccountsAction } from "@/app/(app)/mention-actions";
import type { AccountCandidate } from "@/lib/rich-text/mention-service";
import { DIRECTORY_SEARCH_MIN, type DirectoryEntry } from "@polaris/core";
import { cn, Input, Popover, PopoverAnchor, PopoverContent } from "@polaris/ui";
import { PersonName, PersonRow, PlainNames, RealNames } from "@/components/person-name";
import {
    useEffect,
    useId,
    useRef,
    useState,
    type KeyboardEvent,
    type ReactNode,
    type RefObject
} from "react";

/** A pick: an entry the search found, or one of the fixed options. */
export interface DirectoryChoice {
    readonly kind: DirectoryEntry["kind"] | "self";
    readonly id: string;
    readonly name: string;
    readonly handle?: string | null;
    readonly image?: string | null;
}

/**
 * Anything a search may answer with: a directory entry, or a person a people
 * search found. `kind` defaults to a person and `username` stands in for
 * `handle`, so every search already in use is answered without a mapping.
 */
export interface DirectoryHit {
    readonly kind?: DirectoryEntry["kind"] | "self";
    readonly id: string;
    readonly name: string;
    readonly handle?: string | null;
    readonly username?: string | null;
    readonly image?: string | null;
    /** Why it cannot be picked here, in words. Shown disabled with it. */
    readonly unavailable?: string;
}

/** Somebody picked in `multiple` mode - a person unless `kind` says otherwise. */
export interface PickedPerson {
    readonly id: string;
    readonly name: string;
    readonly kind?: DirectoryEntry["kind"];
}

/** Somebody a people search found. */
export interface FoundPerson extends PickedPerson {
    readonly unavailable?: string;
    /** Drawn under the name, so two people with one name can be told apart. */
    readonly username?: string | null;
    readonly image?: string | null;
}

/** What a search answers. `withheld`: matches it left out for a reason the
 *  list explains (Chat's accounts with no chat). `error`: shown in place of
 *  results - a throttled lookup's "try again in N min" among them. */
export interface DirectoryAnswer<T> {
    readonly results?: readonly T[];
    readonly withheld?: number;
    readonly error?: string;
}

type Search<T> = (query: string) => Promise<DirectoryAnswer<T>>;

/** One empty answer, so clearing an empty list is not a change React redraws
 *  for - a caller's inline `search` would otherwise ask again on every draw. */
const NONE: readonly never[] = [];

/** One pick's identity: a person and an organization may share an id. */
function keyOf(one: { readonly id: string; readonly kind?: string | undefined }): string {
    return `${one.kind ?? "user"}:${one.id}`;
}

/**
 * The fixed options (an account, the caller's organizations) that match what
 * was typed, best match first. Ranked fuzzy rather than a substring, so a typo
 * or a word out of order still finds the organization; the people come from
 * the server's own search.
 */
function matchFixed<T extends { readonly name: string }>(fixed: readonly T[], typed: string): T[] {
    if (fixed.length === 0) return [];
    return new Fuse(fixed, { keys: ["name"], threshold: 0.35, ignoreLocation: true })
        .search(typed)
        .map((result) => result.item);
}

/** Stands for "the search threw", worded at render time. */
const FAILED = "\u0000failed";

/** How long the field sits still before it asks. */
const SEARCH_AFTER = 220;
/** The text mode answers the slot under the caret, so it asks sooner. */
const TEXT_SEARCH_AFTER = 160;

interface BaseProps {
    readonly id?: string;
    readonly placeholder?: string;
    readonly disabled?: boolean;
    readonly "aria-label"?: string;
}

export interface SingleDirectoryProps extends BaseProps {
    readonly mode?: "single";
    readonly value: DirectoryChoice | null;
    readonly onChange: (choice: DirectoryChoice | null) => void;
    /** Who may be offered for what was typed, already trimmed. */
    readonly search: Search<DirectoryHit>;
    /** Options shown before anything is typed, picked in one click. */
    readonly fixed?: readonly DirectoryChoice[];
}

export interface MultipleDirectoryProps<P extends FoundPerson> extends BaseProps {
    readonly mode: "multiple";
    readonly picked: readonly PickedPerson[];
    readonly onChange: (picked: readonly PickedPerson[]) => void;
    /** Ids already in whatever this picks for, so they are not offered as if
     *  adding them would do something. */
    readonly exclude?: readonly string[];
    readonly max?: number;
    readonly label?: string;
    readonly search: Search<P>;
    /** Options shown before anything is typed (organizations), and kept while
     *  typing when their name matches. */
    readonly fixed?: readonly P[];
    /** What to offer beside somebody who cannot be picked - the way to change
     *  that, when there is one. */
    readonly unavailableAction?: (person: P) => ReactNode;
}

export interface TextDirectoryProps<T extends DirectoryHit> extends BaseProps {
    readonly mode: "text";
    /** Form field name, for a form read through FormData. */
    readonly name?: string;
    readonly defaultValue?: string;
    /** Set these two together to drive the field from state instead. */
    readonly value?: string;
    readonly onValueChange?: (value: string) => void;
    /** The account behind a row somebody chose. A typed name never fires it. */
    readonly onPick?: (hit: T) => void;
    /** Enter pressed with no list open: the form would submit, the caller acts. */
    readonly onEnter?: () => void;
    /** False: Enter always goes to `onEnter`, and a suggestion is taken by
     *  click or Tab only - for a field whose Enter acts on exactly what was
     *  typed, where taking the first suggestion would act on somebody else. */
    readonly pickOnEnter?: boolean;
    /** Several accounts in one field, separated by commas. */
    readonly multiple?: boolean;
    readonly autoFocus?: boolean;
    readonly className?: string;
    readonly maxLength?: number;
    /** Who to suggest; every account the caller may find by default. */
    readonly search?: Search<T>;
    /** What picking writes into the field; null leaves the row unpickable. */
    readonly identity?: (hit: T) => string | null;
    /** What the list says when a search finds nobody. Without it the list
     *  stays shut instead: a typed address with no account is not a miss. */
    readonly empty?: string;
    /** The list's accessible name. */
    readonly listLabel?: string;
}

export type DirectoryPickerProps<
    T extends DirectoryHit = AccountCandidate,
    P extends FoundPerson = FoundPerson
> = SingleDirectoryProps | MultipleDirectoryProps<P> | TextDirectoryProps<T>;

export function DirectoryPicker<
    T extends DirectoryHit = AccountCandidate,
    P extends FoundPerson = FoundPerson
>(props: DirectoryPickerProps<T, P>) {
    if (props.mode === "multiple") return <MultiplePicker {...props} />;
    if (props.mode === "text") return <TextPicker {...props} />;
    return <SinglePicker {...props} />;
}

/** The stored identity of an account: its username, or its address. */
function accountIdentity(account: DirectoryHit): string | null {
    return (
        account.username || (account as Partial<AccountCandidate>).email || account.handle || null
    );
}

const searchAccounts: Search<AccountCandidate> = async (query) =>
    (await runAction(
        () => searchAccountsAction({ query }),
        () => undefined
    )) ?? {};

function handleOf(hit: DirectoryHit): string | null {
    return hit.handle ?? hit.username ?? null;
}

function toChoice(hit: DirectoryHit): DirectoryChoice {
    return {
        kind: hit.kind ?? "user",
        id: hit.id,
        name: hit.name,
        handle: handleOf(hit),
        image: hit.image ?? null
    };
}

/**
 * Ask `search` for `query` once the typing pauses. Null asks nothing. Answers
 * can come back out of order; only the newest may win.
 */
function useDirectorySearch<T>(query: string | null, search: Search<T>, after: number) {
    const [results, setResults] = useState<readonly T[]>(NONE);
    const [withheld, setWithheld] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [searching, setSearching] = useState(false);
    const asked = useRef(0);
    const latest = useRef(search);
    useEffect(() => {
        latest.current = search;
    }, [search]);

    useEffect(() => {
        const mine = ++asked.current;
        setError(null);
        if (query === null) {
            setResults(NONE);
            setWithheld(0);
            setSearching(false);
            return;
        }
        setSearching(true);
        const timer = setTimeout(async () => {
            const answer = await latest
                .current(query)
                .catch((): DirectoryAnswer<T> => ({ error: FAILED }));
            if (mine !== asked.current) return;
            setResults(answer.results ?? NONE);
            setWithheld(answer.withheld ?? 0);
            setError(answer.error ?? null);
            setSearching(false);
        }, after);
        return () => clearTimeout(timer);
    }, [query, after]);

    /** Drop what is on screen and anything still on its way. */
    function reset(): void {
        asked.current += 1;
        setResults(NONE);
        setSearching(false);
    }

    return { results, withheld, error, searching, reset };
}

function ChoiceFace({ choice, size }: { choice: DirectoryHit; size: number }) {
    if (choice.kind === "org") {
        return choice.image ? (
            <Avatar
                person={{ id: null, name: choice.name, image: choice.image }}
                size={size}
                square
            />
        ) : (
            <span
                className="flex shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
                style={{ width: size, height: size }}
            >
                <Building2 className="size-3.5" />
            </span>
        );
    }
    return (
        <Avatar
            person={{ id: choice.id, name: choice.name, image: choice.image ?? null }}
            size={size}
        />
    );
}

/** A person is named the way the screen names people; anything else plainly. */
function HitName({ hit }: { hit: DirectoryHit }) {
    return (hit.kind ?? "user") === "user" ? (
        <PersonName id={hit.id} name={hit.name} />
    ) : (
        <>{hit.name}</>
    );
}

/** The listbox every mode draws. */
function DirectoryOptions<H extends DirectoryHit>({
    listId,
    label,
    options,
    active,
    setActive,
    onChoose,
    empty,
    note,
    detail,
    action
}: {
    listId: string;
    label: string;
    options: readonly H[];
    active: number;
    setActive: (index: number) => void;
    onChoose: (hit: H) => void;
    /** What the list says when it has nothing to offer. */
    empty: string;
    /** A line under the options, when the list is short for a reason. */
    note?: string | null;
    /** The second line of a row; defaults to its handle. */
    detail?: (hit: H) => string | null;
    action?: (hit: H) => ReactNode;
}) {
    const t = useTranslations("components");
    // enigma:allow-hand-rolled-select - a type-in combobox, not a select: the
    // search box is the field (chips above it, or a comma list in text mode),
    // so the trigger-and-menu primitives (Select, SearchableSelect,
    // AsyncSelect) do not fit. Placement and flipping come from the Radix
    // popover, pointer and keyboard share one highlight, the arrows skip rows
    // that cannot be picked, typing is the typeahead, the value lives with the
    // caller (no hidden input needed), and the server caps every answer, so the
    // list is never long enough to window.
    return (
        <ul
            id={listId}
            role="listbox"
            aria-label={label}
            className="max-h-64 overflow-y-auto overscroll-contain"
        >
            {options.length === 0 ? (
                <li className="px-2 py-2 text-xs text-muted-foreground" role="presentation">
                    {empty}
                </li>
            ) : (
                options.map((option, index) => {
                    const handle = handleOf(option);
                    const second =
                        option.unavailable ??
                        (detail ? detail(option) : handle ? `@${handle}` : null);
                    return (
                        <li
                            key={`${option.kind ?? "user"}:${option.id}`}
                            id={`${listId}-${index}`}
                            role="option"
                            aria-selected={index === active}
                            aria-disabled={option.unavailable ? true : undefined}
                            onMouseDown={(event) => {
                                // Before the blur, so the press lands.
                                event.preventDefault();
                                onChoose(option);
                            }}
                            onMouseEnter={() => setActive(index)}
                            className={cn(
                                "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                                option.unavailable
                                    ? "cursor-not-allowed"
                                    : cn(
                                          "cursor-pointer",
                                          index === active
                                              ? "bg-option-hover"
                                              : "hover:bg-option-hover/60"
                                      )
                            )}
                        >
                            <PersonRow
                                as="span"
                                personId={(option.kind ?? "user") === "user" ? option.id : null}
                                className={cn(
                                    "flex min-w-0 flex-1 items-center gap-2",
                                    option.unavailable && "opacity-60"
                                )}
                            >
                                <ChoiceFace choice={option} size={20} />
                                <span className="flex min-w-0 flex-col">
                                    <span className="truncate" title={option.name}>
                                        <HitName hit={option} />
                                    </span>
                                    {second ? (
                                        <span
                                            className="truncate text-xs text-muted-foreground"
                                            title={second}
                                        >
                                            {second}
                                        </span>
                                    ) : null}
                                </span>
                            </PersonRow>
                            {option.kind === "org" ? (
                                <span className="shrink-0 text-xs text-muted-foreground">
                                    {t("directory.org")}
                                </span>
                            ) : null}
                            {option.unavailable ? action?.(option) : null}
                        </li>
                    );
                })
            )}
            {note ? (
                <li className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground" role="presentation">
                    {note}
                </li>
            ) : null}
        </ul>
    );
}

/** The next row the arrows may land on, skipping rows that cannot be picked;
 *  where it started when every other row is unavailable. */
function nextAvailable(options: readonly DirectoryHit[], from: number, step: 1 | -1): number {
    const size = options.length;
    for (let moved = 1; moved <= size; moved++) {
        const index = (((from + step * moved) % size) + size) % size;
        if (!options[index]?.unavailable) return index;
    }
    return from;
}

/** Arrow keys, Enter and Escape over a list of options. */
function useListKeys<H extends DirectoryHit>(
    options: readonly H[],
    open: boolean,
    setOpen: (open: boolean) => void,
    choose: (hit: H) => void
) {
    const [active, setActive] = useState(0);
    function onKeyDown(event: KeyboardEvent<HTMLInputElement>): boolean {
        if (event.key === "Escape" && open) {
            event.preventDefault();
            setOpen(false);
            return true;
        }
        if (options.length === 0) return false;
        if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
            setActive((current) => nextAvailable(options, current, 1));
            return true;
        }
        if (event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            setActive((current) => nextAvailable(options, current, -1));
            return true;
        }
        if (event.key === "Enter" && open) {
            const option = options[active];
            if (!option) return false;
            event.preventDefault();
            choose(option);
            return true;
        }
        return false;
    }
    return { active: Math.min(active, Math.max(options.length - 1, 0)), setActive, onKeyDown };
}

/** The search field and its popover, shared by the single and multiple modes. */
function SearchBox({
    field,
    id,
    query,
    setQuery,
    setOpen,
    showing,
    disabled,
    placeholder,
    label,
    listId,
    active,
    hasActive,
    searching,
    onKeyDown,
    children
}: {
    field: RefObject<HTMLInputElement | null>;
    id?: string;
    query: string;
    setQuery: (query: string) => void;
    setOpen: (open: boolean) => void;
    showing: boolean;
    disabled: boolean;
    placeholder: string;
    label: string;
    listId: string;
    active: number;
    hasActive: boolean;
    searching: boolean;
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
    children: ReactNode;
}) {
    return (
        <Popover open={showing} onOpenChange={setOpen}>
            <PopoverAnchor asChild>
                <div className="relative min-w-0">
                    <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input
                        ref={field}
                        id={id}
                        value={query}
                        disabled={disabled}
                        placeholder={placeholder}
                        aria-label={label}
                        role="combobox"
                        aria-expanded={showing}
                        aria-controls={listId}
                        aria-autocomplete="list"
                        aria-activedescendant={
                            showing && hasActive ? `${listId}-${active}` : undefined
                        }
                        autoComplete="off"
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setOpen(true);
                        }}
                        onFocus={() => setOpen(true)}
                        onKeyDown={onKeyDown}
                        className="h-9 w-full min-w-0 rounded-md border border-border bg-field ps-7 pe-7 text-sm hover:border-border-strong focus:border-border-strong disabled:opacity-60"
                    />
                    {searching ? (
                        <Loader2 className="absolute end-2 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
                    ) : null}
                </div>
            </PopoverAnchor>
            <PopoverContent
                align="start"
                className="w-[--radix-popover-trigger-width] min-w-[16rem] p-1"
                // The caret stays in the field: the list follows the typing.
                onOpenAutoFocus={(event) => event.preventDefault()}
                onInteractOutside={(event) => {
                    if (event.target instanceof Node && field.current?.contains(event.target))
                        event.preventDefault();
                }}
            >
                {children}
            </PopoverContent>
        </Popover>
    );
}

function SinglePicker({
    value,
    onChange,
    search,
    fixed = [],
    placeholder,
    id,
    disabled = false,
    "aria-label": ariaLabel
}: SingleDirectoryProps) {
    const t = useTranslations("components");
    const listId = useId();
    const field = useRef<HTMLInputElement | null>(null);
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);

    // Trailing spaces do not change the question, so they do not ask again.
    const asking = query.trim();
    const typed = asking.length >= DIRECTORY_SEARCH_MIN;
    const found = useDirectorySearch(typed ? asking : null, search, SEARCH_AFTER);

    // The fixed options stay offered while typing when their name matches, so
    // "my account" is never more than one click away.
    const options: readonly DirectoryHit[] = typed
        ? [...matchFixed(fixed, asking), ...found.results]
        : fixed;

    function choose(hit: DirectoryHit): void {
        if (hit.unavailable) return;
        onChange(toChoice(hit));
        setQuery("");
        found.reset();
        setOpen(false);
    }
    const keys = useListKeys(options, open, setOpen, choose);

    if (value) {
        return (
            <div className="flex h-9 min-w-0 items-center gap-2 rounded-md border border-border bg-field px-2 text-sm">
                <ChoiceFace choice={value} size={20} />
                <span className="min-w-0 flex-1 truncate" title={value.name}>
                    {value.name}
                </span>
                {value.handle ? (
                    <span
                        className="max-w-[9rem] shrink-0 truncate text-xs text-muted-foreground"
                        title={value.handle}
                    >
                        @{value.handle}
                    </span>
                ) : null}
                <button
                    type="button"
                    disabled={disabled}
                    aria-label={t("directory.clear", { name: value.name })}
                    onClick={() => {
                        onChange(null);
                        requestAnimationFrame(() => field.current?.focus());
                    }}
                    className="shrink-0 rounded-full p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                >
                    <X className="size-3.5" />
                </button>
            </div>
        );
    }

    const label = ariaLabel ?? t("directory.label");
    const showing = open && (options.length > 0 || typed);
    return (
        <PlainNames>
            <SearchBox
                field={field}
                id={id}
                query={query}
                setQuery={setQuery}
                setOpen={setOpen}
                showing={showing}
                disabled={disabled}
                placeholder={placeholder ?? t("directory.placeholder")}
                label={label}
                listId={listId}
                active={keys.active}
                hasActive={options[keys.active] !== undefined}
                searching={found.searching}
                onKeyDown={(event) => void keys.onKeyDown(event)}
            >
                <DirectoryOptions
                    listId={listId}
                    label={label}
                    options={options}
                    active={keys.active}
                    setActive={keys.setActive}
                    onChoose={choose}
                    empty={
                        (found.error === FAILED ? t("directory.failed") : found.error) ??
                        (found.searching ? t("directory.looking") : t("directory.nobody"))
                    }
                />
            </SearchBox>
        </PlainNames>
    );
}

function MultiplePicker<P extends FoundPerson>({
    picked,
    onChange,
    exclude = [],
    max,
    label,
    search,
    fixed = NONE,
    unavailableAction,
    placeholder,
    id,
    disabled = false,
    "aria-label": ariaLabel
}: MultipleDirectoryProps<P>) {
    const t = useTranslations("components");
    const listId = useId();
    const field = useRef<HTMLInputElement | null>(null);
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);

    const asking = query.trim();
    const typed = asking.length >= DIRECTORY_SEARCH_MIN;
    const found = useDirectorySearch(typed ? asking : null, search, SEARCH_AFTER);

    // A person and an organization never share a key, whatever their ids.
    const taken = new Set([...exclude.map((one) => keyOf({ id: one })), ...picked.map(keyOf)]);
    const listed = typed ? [...matchFixed(fixed, asking), ...found.results] : fixed;
    const offered = listed.filter((person, index) => {
        const key = keyOf(person);
        return !taken.has(key) && listed.findIndex((other) => keyOf(other) === key) === index;
    });
    const full = max !== undefined && picked.length >= max;

    function choose(person: P): void {
        if (person.unavailable || full) return;
        // The box empties with the press: the name is now a chip above it, and
        // leaving the text behind means the next person is searched for by
        // typing over somebody else's name.
        setQuery("");
        found.reset();
        setOpen(false);
        const pick: PickedPerson =
            person.kind && person.kind !== "user"
                ? { id: person.id, name: person.name, kind: person.kind }
                : { id: person.id, name: person.name };
        onChange([...picked, pick]);
    }
    const keys = useListKeys(offered, open, setOpen, choose);

    const name = ariaLabel ?? label ?? t("picker.label");
    const showing = open && (typed || offered.length > 0);
    // Why the list is short, when it is short for a reason: somebody who has
    // just typed a colleague's name and been told "nobody" reads it as a broken
    // search. Only Chat's search holds anybody back, so this is never untrue.
    const note =
        !found.searching && found.withheld > 0
            ? `${t("picker.withheld", { count: found.withheld })} ${t("picker.withheldHint")}`
            : null;

    return (
        <PlainNames>
            <div className="flex min-w-0 flex-col gap-2">
                {picked.length > 0 && (
                    <ul className="flex flex-wrap gap-1">
                        {picked.map((person) => (
                            <li key={keyOf(person)} className="min-w-0">
                                <PersonRow
                                    as="span"
                                    personId={(person.kind ?? "user") === "user" ? person.id : null}
                                    className="flex min-w-0 items-center gap-1 rounded-full bg-muted py-0.5 ps-0.5 pe-1.5 text-xs"
                                >
                                    <ChoiceFace choice={person} size={18} />
                                    <span className="max-w-[10rem] truncate" title={person.name}>
                                        <HitName hit={person} />
                                    </span>
                                    <button
                                        type="button"
                                        disabled={disabled}
                                        aria-label={t("picker.remove", { name: person.name })}
                                        onClick={() =>
                                            onChange(
                                                picked.filter(
                                                    (entry) => keyOf(entry) !== keyOf(person)
                                                )
                                            )
                                        }
                                        className="rounded-full p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                                    >
                                        <X className="size-3" />
                                    </button>
                                </PersonRow>
                            </li>
                        ))}
                    </ul>
                )}
                <SearchBox
                    field={field}
                    id={id}
                    query={query}
                    setQuery={setQuery}
                    setOpen={setOpen}
                    showing={showing}
                    disabled={disabled || full}
                    placeholder={full ? t("picker.full") : (placeholder ?? t("picker.placeholder"))}
                    label={name}
                    listId={listId}
                    active={keys.active}
                    hasActive={offered[keys.active] !== undefined}
                    searching={found.searching}
                    onKeyDown={(event) => void keys.onKeyDown(event)}
                >
                    <DirectoryOptions
                        listId={listId}
                        label={name}
                        options={offered}
                        active={keys.active}
                        setActive={keys.setActive}
                        onChoose={choose}
                        empty={
                            (found.error === FAILED ? t("directory.failed") : found.error) ??
                            (found.searching ? t("picker.looking") : t("picker.nobody"))
                        }
                        note={note}
                        action={unavailableAction}
                    />
                </SearchBox>
            </div>
        </PlainNames>
    );
}

/**
 * Write a value the way a keystroke would.
 *
 * Assigning to `input.value` leaves React's change tracking convinced the field
 * never moved, so a form watching itself for edits never hears of it. Going
 * through the prototype's setter makes the change visible to both.
 */
function writeValue(node: HTMLInputElement, next: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter) setter.call(node, next);
    else node.value = next;
    node.dispatchEvent(new Event("input", { bubbles: true }));
}

function TextPicker<T extends DirectoryHit>({
    name,
    defaultValue,
    value,
    onValueChange,
    onPick,
    onEnter,
    pickOnEnter = true,
    multiple = false,
    autoFocus = false,
    className,
    maxLength,
    search,
    identity = accountIdentity,
    empty,
    listLabel,
    placeholder,
    id,
    disabled = false,
    "aria-label": ariaLabel
}: TextDirectoryProps<T>) {
    const t = useTranslations("components");
    const listId = useId();
    const field = useRef<HTMLInputElement | null>(null);
    const [open, setOpen] = useState(false);
    // The slot under the caret, minus the "@" people write in a description; null
    // when the caret sits in nothing to ask about. Read on every keystroke and
    // caret move, so the list always answers the entry being typed.
    const [query, setQuery] = useState<string | null>(null);
    // Set while this field writes to itself, so the write - announced as an edit
    // on purpose - does not reopen the list on the name just chosen.
    const writing = useRef(false);
    const found = useDirectorySearch(
        query,
        (search ?? searchAccounts) as Search<T>,
        TEXT_SEARCH_AFTER
    );

    function read(): void {
        const node = field.current;
        if (!node || disabled) return;
        const token = tokenAt(node.value, node.selectionStart ?? node.value.length, multiple);
        const asked = token.value.replace(/^@+/, "");
        // Nothing typed in this slot and no "@" asking for the list.
        if (asked === "" && !token.value.startsWith("@")) {
            setQuery(null);
            setOpen(false);
            return;
        }
        setQuery(asked);
        setOpen(true);
    }

    const options = found.results.map((hit) =>
        identity(hit) === null && !hit.unavailable
            ? { ...hit, unavailable: t("directory.noIdentity") }
            : hit
    );

    function choose(hit: T): void {
        const node = field.current;
        const written = identity(hit);
        if (!node || hit.unavailable || written === null) return;
        const text = node.value;
        const token = tokenAt(text, node.selectionStart ?? text.length, multiple);
        // A field that holds several gets the comma it is about to need, unless
        // the next name is already sitting there behind one.
        const tail = text.slice(token.end);
        const separate = multiple && !TOKEN_SEPARATOR.test(tail.charAt(0));
        const next = `${text.slice(0, token.start)}${written}${separate ? ", " : ""}${tail}`;
        const caret = token.start + written.length + (separate ? 2 : 0);
        found.reset();
        setQuery(null);
        setOpen(false);
        if (onValueChange) {
            onValueChange(next);
        } else {
            writing.current = true;
            try {
                writeValue(node, next);
            } finally {
                writing.current = false;
            }
        }
        node.focus();
        // A controlled field has not been given the new value yet.
        if (!onValueChange) node.setSelectionRange(caret, caret);
        // Last, so whatever this starts sees the field already holding the name.
        onPick?.(hit);
    }
    const keys = useListKeys(options, open, setOpen, choose);

    const answered = options.length > 0 || found.error !== null;
    const asksEnough = query !== null && query.length >= DIRECTORY_SEARCH_MIN;
    const showing = open && query !== null && (answered || (empty !== undefined && asksEnough));
    const label = listLabel ?? ariaLabel ?? t("directory.label");

    return (
        // A field that names an account matches on the identity beside the name,
        // so the name here is the account's own.
        <RealNames>
            <Popover open={showing} onOpenChange={setOpen}>
                <PopoverAnchor asChild>
                    <div className="relative min-w-0">
                        <Input
                            id={id}
                            ref={field}
                            name={name}
                            value={value}
                            defaultValue={defaultValue}
                            placeholder={placeholder}
                            disabled={disabled}
                            autoFocus={autoFocus}
                            maxLength={maxLength}
                            autoComplete="off"
                            aria-label={ariaLabel}
                            aria-expanded={showing}
                            aria-controls={listId}
                            aria-autocomplete="list"
                            aria-activedescendant={
                                showing && options[keys.active]
                                    ? `${listId}-${keys.active}`
                                    : undefined
                            }
                            role="combobox"
                            className={className}
                            onChange={(event) => {
                                if (writing.current) return;
                                onValueChange?.(event.target.value);
                                read();
                            }}
                            onKeyUp={(event) => {
                                // The caret moved along the line without the value
                                // changing, so the entry it sits in moved with it.
                                if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
                                    read();
                            }}
                            onBlur={() => setOpen(false)}
                            onKeyDown={(event) => {
                                const enterTyped = event.key === "Enter" && !pickOnEnter;
                                if (
                                    showing &&
                                    (event.key === "Tab" || (event.key === "Enter" && pickOnEnter))
                                ) {
                                    // Enter would submit the form and Tab would leave
                                    // it before the name on show had been taken.
                                    const option = options[keys.active];
                                    if (option && !option.unavailable) {
                                        event.preventDefault();
                                        choose(option);
                                        return;
                                    }
                                }
                                if (!enterTyped && keys.onKeyDown(event)) return;
                                if (event.key === "Enter" && onEnter && (!showing || enterTyped)) {
                                    event.preventDefault();
                                    onEnter();
                                }
                            }}
                        />
                    </div>
                </PopoverAnchor>
                <PopoverContent
                    align="start"
                    className="w-[--radix-popover-trigger-width] min-w-[16rem] p-1"
                    onOpenAutoFocus={(event) => event.preventDefault()}
                    onInteractOutside={(event) => {
                        if (event.target instanceof Node && field.current?.contains(event.target))
                            event.preventDefault();
                    }}
                >
                    <DirectoryOptions
                        listId={listId}
                        label={label}
                        options={options}
                        active={keys.active}
                        setActive={keys.setActive}
                        onChoose={choose}
                        empty={
                            (found.error === FAILED ? t("directory.failed") : found.error) ??
                            (found.searching
                                ? t("directory.looking")
                                : (empty ?? t("directory.nobody")))
                        }
                        detail={(hit) => identity(hit)}
                    />
                </PopoverContent>
            </Popover>
        </RealNames>
    );
}
