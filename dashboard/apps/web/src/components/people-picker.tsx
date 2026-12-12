"use client";

/**
 * Picking people, wherever a screen needs some.
 *
 * It began in Chat and now also builds the list a privacy setting names, which
 * is why it takes the search rather than choosing one: who may be offered is the
 * caller's question, and it has different answers in a room and on an account's
 * own settings screen.
 *
 * **It lists nobody.** An empty box shows an empty list, and so does a single
 * letter: a picker that fills itself with everybody on the instance the moment
 * it opens is a user directory, and nobody signed up to be in one. What it
 * offers is what the search allowed - which leaves out anybody who has taken
 * themselves out of it, and anybody without the chat.
 *
 * Chosen people become chips above the field rather than checkmarks in a list,
 * because the question at the end is "who did I pick", and answering it by
 * scrolling a list looking for ticks is the failure this shape avoids.
 *
 * Names are drawn plainly. This is a list being scanned for the one that
 * matches, not a place anybody is being introduced - see `PlainNames`.
 */

import { cn } from "@polaris/ui";
import { Avatar } from "@/components/avatar";
import { Loader2, Search, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PersonName, PersonRow, PlainNames } from "@/components/person-name";

export interface PickedPerson {
    readonly id: string;
    readonly name: string;
}

/**
 * Somebody a search found.
 *
 * `unavailable` is why they cannot be picked HERE, in words, when the search
 * decided they cannot. They are still shown - the person typing their name knows
 * they exist, and an empty list reads as a broken search - but grayed out with
 * the reason, so nobody is offered and then refused.
 */
export interface FoundPerson extends PickedPerson {
    readonly unavailable?: string;
    /** Their handle, drawn under the name when the search sends it, so two
     *  people with one name can be told apart before either is picked. */
    readonly username?: string | null;
}

/** How long the field sits still before it asks. Long enough that typing a name
 *  is one request rather than eight. */
const SEARCH_AFTER = 220;

/** Below this nothing is asked at all - the same floor the server keeps, said
 *  here too so the request is never made. */
const SHORTEST = 2;

export function PeoplePicker<P extends FoundPerson = FoundPerson>({
    picked,
    onChange,
    exclude = [],
    max,
    label,
    search,
    unavailableAction
}: {
    picked: readonly PickedPerson[];
    onChange: (picked: readonly PickedPerson[]) => void;
    /** Ids that are already in whatever this is picking for, so they are not
     *  offered as if adding them would do something. */
    exclude?: readonly string[];
    max?: number;
    label?: string;
    /** Who may be offered. Chat passes its own, which leaves out anybody whose
     *  chat is switched off - they have no screen a message could arrive on -
     *  and says how many it left out, so the list can explain itself. */
    search: (query: string) => Promise<{ results?: P[]; withheld?: number; error?: string }>;
    /** What to offer beside somebody who cannot be picked - the way to change
     *  that, when there is one. */
    unavailableAction?: (person: P) => ReactNode;
}) {
    const t = useTranslations("components");
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<readonly P[]>([]);
    const [withheld, setWithheld] = useState(0);
    const [searching, setSearching] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Answers can come back out of order; only the newest one may win.
    const asked = useRef(0);

    useEffect(() => {
        const term = query.trim();
        const mine = ++asked.current;
        // Nothing is asked for a box with nothing in it. Not only because the
        // answer would be empty: a request that runs the moment the picker
        // mounts is a request an account without the app can be refused, and
        // being refused a search you did not ask for takes you off the page.
        if (term.length < SHORTEST) {
            setResults([]);
            setWithheld(0);
            setError(null);
            setSearching(false);
            return;
        }
        setSearching(true);
        const timer = setTimeout(async () => {
            const result = await search(term).catch(() => ({ error: t("directory.failed") }) as const);
            if (mine !== asked.current) return;
            setResults("results" in result ? (result.results ?? []) : []);
            setWithheld("withheld" in result ? (result.withheld ?? 0) : 0);
            setError(result.error ?? null);
            setSearching(false);
        }, SEARCH_AFTER);
        return () => clearTimeout(timer);
    }, [query, search, t]);

    const taken = new Set([...exclude, ...picked.map((person) => person.id)]);
    const offered = results.filter((person) => !taken.has(person.id));
    const full = max !== undefined && picked.length >= max;

    return (
        <PlainNames>
            <div className="flex flex-col gap-2">
                {picked.length > 0 && (
                    <ul className="flex flex-wrap gap-1">
                        {picked.map((person) => (
                            <li key={person.id}>
                                <PersonRow
                                    as="span"
                                    personId={person.id}
                                    className="flex items-center gap-1 rounded-full bg-muted py-0.5 ps-0.5 pe-1.5 text-xs"
                                >
                                    <Avatar person={person} size={18} />
                                    <span className="max-w-[10rem] truncate" title={person.name}>
                                        <PersonName id={person.id} name={person.name} />
                                    </span>
                                    <button
                                        type="button"
                                        aria-label={t("picker.remove", { name: person.name })}
                                        onClick={() =>
                                            onChange(
                                                picked.filter((entry) => entry.id !== person.id)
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

                <div className="relative">
                    <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input
                        value={query}
                        disabled={full}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={full ? t("picker.full") : t("picker.placeholder")}
                        aria-label={label ?? t("picker.label")}
                        className="h-8 w-full rounded-md border border-border bg-field ps-7 pe-7 text-sm hover:border-border-strong focus:border-border-strong disabled:opacity-60"
                    />
                    {searching && (
                        <Loader2 className="absolute end-2 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
                    )}
                </div>

                {/* Why the list is short, when it is short for a reason. Somebody
                    who has just typed a colleague's name and been told "nobody"
                    reads it as a broken search; the account is real, it simply
                    cannot receive a message. */}
                {!searching && withheld > 0 && query.trim().length >= SHORTEST && (
                    <p className="px-2 text-xs text-muted-foreground">
                        {/* Chat's is the only search that holds anybody back today,
                            and it holds back accounts with no chat to receive the
                            message. Every other caller answers with `withheld: 0`,
                            so this never appears where it would not be true. */}
                        {t("picker.withheld", { count: withheld })} {t("picker.withheldHint")}
                    </p>
                )}

                <ul className="max-h-48 overflow-y-auto overscroll-contain">
                    {offered.length === 0 ? (
                        <li className="px-2 py-2 text-xs text-muted-foreground">
                            {query.trim().length < SHORTEST
                                ? t("picker.typeSomething")
                                : searching
                                  ? t("picker.looking")
                                  : (error ?? t("picker.nobody"))}
                        </li>
                    ) : (
                        offered.map((person) =>
                            person.unavailable ? (
                                <li
                                    key={person.id}
                                    aria-disabled="true"
                                    className="flex items-center gap-2 px-2 py-1.5 text-sm"
                                >
                                    <span className="flex min-w-0 flex-1 items-center gap-2 opacity-60">
                                        <Avatar person={person} size={20} />
                                        <span className="flex min-w-0 flex-col">
                                            <span className="truncate" title={person.name}>
                                                <PersonName id={person.id} name={person.name} />
                                            </span>
                                            <span
                                                className="truncate text-xs text-muted-foreground"
                                                title={person.unavailable}
                                            >
                                                {person.unavailable}
                                            </span>
                                        </span>
                                    </span>
                                    {unavailableAction?.(person)}
                                </li>
                            ) : (
                                <li key={person.id}>
                                    <PersonRow
                                        as="button"
                                        personId={person.id}
                                        type="button"
                                        disabled={full}
                                        onClick={() => {
                                            // The box empties with the press: the
                                            // name is now a chip above it, and
                                            // leaving the text behind means the
                                            // next person is searched for by
                                            // typing over somebody else's name.
                                            setQuery("");
                                            setResults([]);
                                            onChange([
                                                ...picked,
                                                { id: person.id, name: person.name }
                                            ]);
                                        }}
                                        className={cn(
                                            "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors hover:bg-muted disabled:opacity-60"
                                        )}
                                    >
                                        <Avatar person={person} size={20} />
                                        <span className="flex min-w-0 flex-col">
                                            <span className="truncate" title={person.name}>
                                                <PersonName id={person.id} name={person.name} />
                                            </span>
                                            {person.username && (
                                                <span className="truncate text-xs text-muted-foreground">
                                                    @{person.username}
                                                </span>
                                            )}
                                        </span>
                                    </PersonRow>
                                </li>
                            )
                        )
                    )}
                </ul>
            </div>
        </PlainNames>
    );
}
