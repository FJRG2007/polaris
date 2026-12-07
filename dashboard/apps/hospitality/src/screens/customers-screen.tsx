"use client";

/**
 * The manager's customers: the venue group's list with a search on the
 * server and a page at a time, each customer's history (visits, spend, last
 * visit, favorites, their card), adding, editing, erasing on request, the
 * export of those who said yes to marketing, and the loyalty program.
 */

import { HINT, TOUCH } from "./touch";
import { FieldsSkeleton, ListSkeleton } from "./skeleton-shapes";
import { useMoney } from "./menu-screen";
import { useHospitalityFormat } from "./format";
import { hostUi } from "@polaris/app-host/client";
import { LoadFailed, NoVenue } from "./states";
import { useHospitalityLive } from "./live-client";
import { unwrap, useHospitalityT } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { CustomerForm, useBalanceText } from "./check-customer";
import { useCallback, useEffect, useRef, useState } from "react";
import { Download, ExternalLink, Gift, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import type { CustomerHistory, CustomerRow } from "../lib/customers";
import type { LoyaltySettings } from "../lib/loyalty";
import { DEFAULT_PROGRAM, LOYALTY_KINDS, type LoyaltyKind, type LoyaltyProgram, type LoyaltyUnit } from "../model/loyalty";
import { customerHistoryAction, eraseCustomerAction, exportCustomersAction, readCustomersAction, readLoyaltyAction, saveProgramAction, setLoyaltyGroupAction } from "../actions/customers";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, Select, cn, useToast } from "@polaris/ui";

const PAGE = 50;

function download(name: string, content: string) {
    const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CustomersScreen() {
    const t = useHospitalityT();
    const toast = useToast();
    const balanceText = useBalanceText();
    const format = useHospitalityFormat();
    const [venue, setVenue] = useState<{ id: string; currency: string } | null | undefined>(undefined);
    const [rows, setRows] = useState<CustomerRow[] | null>(null);
    const [more, setMore] = useState(false);
    const [unit, setUnit] = useState<LoyaltyUnit | null>(null);
    const [target, setTarget] = useState(DEFAULT_PROGRAM.stampsForReward);
    const [failed, setFailed] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState<string | "new" | null>(null);
    const [program, setProgram] = useState(false);
    const [exporting, setExporting] = useState(false);
    const money = useMoney(venue?.currency ?? "EUR");
    const asked = useRef(0);

    const load = useCallback((after: { name: string; id: string } | null = null) => {
        const n = ++asked.current;
        unwrap(() => readCustomersAction({ venueId: chosenVenue(), query, take: PAGE, after }), t("errors.loadFailed"))
            .then((answer) => {
                if (n !== asked.current) return;
                setFailed(null);
                setVenue(answer.venue);
                setUnit(answer.unit);
                setMore(answer.more);
                setRows((now) => (after ? [...(now ?? []), ...answer.customers] : answer.customers));
            })
            .catch((caught: Error) => { if (n === asked.current) setFailed(caught.message); });
    }, [query, t]);
    useEffect(() => {
        const timer = window.setTimeout(() => load(null), 250);
        return () => window.clearTimeout(timer);
    }, [load]);
    useHospitalityLive(venue?.id ?? null, () => load(null));
    useEffect(() => {
        if (!venue || unit !== "stamps") return;
        unwrap(() => readLoyaltyAction({ venueId: venue.id }), t("errors.loadFailed"))
            .then((answer) => setTarget(answer.settings.program.stampsForReward))
            .catch(() => undefined);
    }, [venue, unit, t]);

    if (failed && venue === undefined) return <LoadFailed message={failed} onRetry={() => load(null)} />;
    if (venue === undefined) return <div className="p-4"><ListSkeleton count={5} framed /></div>;
    if (venue === null) return <NoVenue manager onReady={() => load(null)} />;

    const exportCsv = () => {
        setExporting(true);
        unwrap(() => exportCustomersAction({ venueId: venue.id }), t("errors.loadFailed"))
            .then((answer) => {
                if (answer.count === 0) toast.show({ title: t("customers.exportNone") });
                else download(t("customers.exportFile"), answer.csv);
            })
            .catch((caught: Error) => toast.show({ title: t("errors.loadFailed"), body: caught.message }))
            .finally(() => setExporting(false));
    };
    const last = rows?.at(-1);
    const shownProgram = { kind: (unit ?? "off") as LoyaltyKind, stampsForReward: target };

    return (
        <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-4 p-4 sm:p-6">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 className="min-w-0 flex-[1_1_16rem] truncate text-lg font-semibold">{t("customers.title")}</h2>
                <Button className={TOUCH} variant="outline" onClick={() => setProgram(true)}>
                    <Gift aria-hidden /> {t("loyalty.title")}
                </Button>
                <Button className={TOUCH} variant="outline" disabled={exporting} onClick={exportCsv} title={t("customers.exportHint")}>
                    <Download aria-hidden /> {t("customers.export")}
                </Button>
                <Button className={TOUCH} onClick={() => setOpen("new")}>
                    <Plus aria-hidden /> {t("customers.new")}
                </Button>
            </div>
            <div className="relative">
                <Search className="absolute start-2.5 top-1/2 size-4 shrink-0 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input className="ps-8" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("customers.search")} aria-label={t("customers.search")} />
            </div>
            {rows === null ? (
                <ListSkeleton count={5} framed />
            ) : rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{query.trim() ? t("customers.noMatch") : t("customers.empty")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y rounded-lg border" aria-label={t("customers.title")} data-testid="customer-list">
                    {rows.map((c) => (
                        <li key={c.id} className="min-w-0">
                            <button type="button" className={cn("flex w-full min-w-0 items-center gap-3 px-3 py-2 text-start hover:bg-muted/50", TOUCH)} onClick={() => setOpen(c.id)}>
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate font-medium" title={c.name}>{c.name}</span>
                                    <span className="truncate text-xs text-muted-foreground">
                                        {[c.phone, t("customers.visitsCount", { count: c.visits }), c.lastVisit ? t("customers.lastOn", { date: format.date(c.lastVisit) }) : ""].filter(Boolean).join(" - ")}
                                    </span>
                                </span>
                                <span className="flex shrink-0 flex-col items-end">
                                    <span className="font-semibold tabular-nums">{money(c.spend)}</span>
                                    {unit ? <span className="text-xs tabular-nums text-muted-foreground">{balanceText(shownProgram, c.balance)}</span> : null}
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {more && last ? (
                <Button className={cn("self-center", TOUCH)} variant="outline" onClick={() => load({ name: last.name, id: last.id })}>
                    {t("customers.more")}
                </Button>
            ) : null}
            {open === "new" ? (
                <Dialog open onOpenChange={(o) => !o && setOpen(null)}>
                    <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle>{t("customers.new")}</DialogTitle>
                        </DialogHeader>
                        <CustomerForm venueId={venue.id} customer={null} onCancel={() => setOpen(null)} onSaved={(c) => { setOpen(c.id); load(null); }} />
                    </DialogContent>
                </Dialog>
            ) : open ? (
                <CustomerDialog venueId={venue.id} customerId={open} money={money} program={shownProgram} onClose={() => setOpen(null)} onChanged={() => load(null)} />
            ) : null}
            {program ? <LoyaltyDialog venueId={venue.id} money={money} onClose={() => setProgram(false)} onSaved={() => load(null)} /> : null}
        </div>
    );
}

/** One customer: what they spent and like, their card, and editing or erasing them. */
function CustomerDialog(props: { venueId: string; customerId: string; money: (c: number) => string; program: Pick<LoyaltyProgram, "kind" | "stampsForReward">; onClose: () => void; onChanged: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const balanceText = useBalanceText();
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    const [history, setHistory] = useState<CustomerHistory | null>(null);
    const [cardLink, setCardLink] = useState<string | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [erasing, setErasing] = useState(false);
    const [pending, setPending] = useState(false);
    const load = useCallback(() => {
        unwrap(() => customerHistoryAction({ venueId: props.venueId, customerId: props.customerId }), t("errors.loadFailed"))
            .then((answer) => { setHistory(answer.history); setCardLink(answer.cardLink); setFailed(null); })
            .catch((caught: Error) => setFailed(caught.message));
    }, [props.venueId, props.customerId, t]);
    useEffect(load, [load]);
    const erase = () => {
        setPending(true);
        unwrap(() => eraseCustomerAction({ venueId: props.venueId, customerId: props.customerId }), t("errors.saveFailed"))
            .then(() => { toast.show({ title: t("customers.erased") }); props.onChanged(); props.onClose(); })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setPending(false));
    };
    const h = history;
    return (
        <Dialog open onOpenChange={(o) => !o && props.onClose()}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{h?.name ?? t("customers.title")}</DialogTitle>
                </DialogHeader>
                {failed && !h ? (
                    <div className="flex items-center gap-2 text-sm">
                        <span className="min-w-0 flex-1">{failed}</span>
                        <Button variant="outline" onClick={load}>{t("actions.retry")}</Button>
                    </div>
                ) : !h ? (
                    <FieldsSkeleton count={4} />
                ) : editing ? (
                    <CustomerForm venueId={props.venueId} customer={h} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); load(); props.onChanged(); }} />
                ) : erasing ? (
                    <div className="flex min-w-0 flex-col gap-3">
                        <p className="text-sm">{t("customers.eraseHint")}</p>
                        <DialogFooter>
                            <Button variant="ghost" onClick={() => setErasing(false)}>{t("actions.cancel")}</Button>
                            <Button variant="danger" disabled={pending} onClick={erase}>
                                <Trash2 aria-hidden /> {t("customers.eraseConfirm")}
                            </Button>
                        </DialogFooter>
                    </div>
                ) : (
                    <div className="flex min-w-0 flex-col gap-4">
                        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                            <Stat label={t("customers.visits")} value={format.number(h.visits)} />
                            <Stat label={t("customers.spend")} value={props.money(h.spend)} />
                            <Stat label={t("customers.lastVisit")} value={h.lastVisit ? format.date(h.lastVisit) : t("customers.never")} />
                            <Stat label={t("customers.balance")} value={props.program.kind === "off" ? t("loyalty.offShort") : balanceText(props.program, h.balance)} />
                        </dl>
                        {[h.phone, h.email].some(Boolean) ? <p className="truncate text-sm text-muted-foreground">{[h.phone, h.email].filter(Boolean).join(" - ")}</p> : null}
                        {h.allergies ? <p className="rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-sm">{t("customers.allergiesSay", { text: h.allergies })}</p> : null}
                        {h.note ? <p className="text-sm text-muted-foreground">{h.note}</p> : null}
                        <p className={HINT}>
                            {h.marketingConsent && h.consentAt ? t("customers.consentOn", { date: format.date(h.consentAt) }) : t("customers.consentOff")}
                        </p>
                        {h.favorites.length > 0 ? (
                            <div className="flex min-w-0 flex-col gap-1">
                                <h3 className="text-sm font-medium">{t("customers.favorites")}</h3>
                                <p className="text-sm">{h.favorites.join(", ")}</p>
                            </div>
                        ) : null}
                        {h.recent.length > 0 ? (
                            <div className="flex min-w-0 flex-col gap-1">
                                <h3 className="text-sm font-medium">{t("customers.recent")}</h3>
                                <ul className="flex max-h-48 min-w-0 flex-col gap-1 overflow-y-auto text-sm">
                                    {h.recent.map((o) => (
                                        <li key={o.id} className="flex min-w-0 items-baseline gap-2">
                                            <span className="min-w-0 flex-1 truncate">{[o.closedAt ? format.date(o.closedAt) : "", o.ticketNo ?? "", o.venue].filter(Boolean).join(" - ")}</span>
                                            <span className="shrink-0 tabular-nums">{props.money(o.total)}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ) : null}
                        {h.code ? (
                            <div className="flex min-w-0 items-center gap-3 rounded-md border p-3" data-testid="customer-card">
                                {QRCodeSVG ? (
                                    <div className="shrink-0 rounded bg-white p-2">
                                        <QRCodeSVG value={h.code} size={96} />
                                    </div>
                                ) : null}
                                <div className="flex min-w-0 flex-1 flex-col gap-1">
                                    <span className="text-xs text-muted-foreground">{t("customers.cardCode")}</span>
                                    <span className="font-mono text-lg tracking-widest">{h.code}</span>
                                    {cardLink ? (
                                        <a className="inline-flex items-center gap-1 text-sm underline" href={cardLink} target="_blank" rel="noreferrer">
                                            <ExternalLink className="size-4" aria-hidden /> {t("customers.cardPage")}
                                        </a>
                                    ) : null}
                                </div>
                            </div>
                        ) : null}
                        <DialogFooter>
                            <Button variant="ghost" onClick={() => setErasing(true)}>
                                <Trash2 aria-hidden /> {t("customers.erase")}
                            </Button>
                            <Button variant="outline" onClick={() => setEditing(true)}>
                                <Pencil aria-hidden /> {t("customers.edit")}
                            </Button>
                        </DialogFooter>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}

function Stat({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex min-w-0 flex-col">
            <dt className="truncate text-xs text-muted-foreground">{label}</dt>
            <dd className="truncate font-semibold tabular-nums" title={value}>{value}</dd>
        </div>
    );
}

/** A whole number typed into a field, or null. */
function whole(text: string, min: number, max: number): number | null {
    if (!/^\d+$/.test(text.trim())) return null;
    const n = Number(text.trim());
    return n >= min && n <= max ? n : null;
}

/** The program of the venue's group, and which venues share it. */
export function LoyaltyDialog(props: { venueId: string; money: (c: number) => string; onClose: () => void; onSaved: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [settings, setSettings] = useState<LoyaltySettings | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [kind, setKind] = useState<LoyaltyKind>("off");
    const [perEuro, setPerEuro] = useState("1");
    const [per100, setPer100] = useState("500");
    const [minimum, setMinimum] = useState("100");
    const [target, setTarget] = useState("9");
    const [categories, setCategories] = useState<string[]>([]);
    const [group, setGroup] = useState("");
    const [pending, setPending] = useState(false);
    const load = useCallback(() => {
        unwrap(() => readLoyaltyAction({ venueId: props.venueId }), t("errors.loadFailed"))
            .then((answer) => {
                const p = answer.settings.program;
                setSettings(answer.settings);
                setKind(p.kind);
                setPerEuro(String(p.pointsPerEuro));
                setPer100(String(p.centsPer100));
                setMinimum(String(p.minRedeem));
                setTarget(String(p.stampsForReward));
                setCategories([...p.stampCategoryIds]);
                setGroup(answer.settings.groupVenueId ?? "");
                setFailed(null);
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [props.venueId, t]);
    useEffect(load, [load]);
    const values = { pointsPerEuro: whole(perEuro, 1, 100), centsPer100: whole(per100, 1, 100_000), minRedeem: whole(minimum, 1, 100_000), stampsForReward: whole(target, 2, 50) };
    const ready = Object.values(values).every((v) => v !== null);
    const save = async () => {
        if (!ready || pending || !settings) return;
        setPending(true);
        try {
            const groupVenueId = group === "" ? null : group;
            if (groupVenueId !== settings.groupVenueId) await unwrap(() => setLoyaltyGroupAction({ venueId: props.venueId, groupVenueId }), t("errors.saveFailed"));
            await unwrap(() => saveProgramAction({ venueId: props.venueId, kind, ...(values as Record<keyof typeof values, number>), stampCategoryIds: categories }), t("errors.saveFailed"));
            toast.show({ title: t("loyalty.saved") });
            props.onSaved();
            props.onClose();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setPending(false);
        }
    };
    const categoryName = new Map((settings?.categories ?? []).map((c) => [c.id, c.name]));
    const addable = (settings?.categories ?? []).filter((c) => !categories.includes(c.id));
    const kindLabel: Record<LoyaltyKind, string> = { off: t("loyalty.kinds.off"), points: t("loyalty.kinds.points"), stamps: t("loyalty.kinds.stamps") };
    return (
        <Dialog open onOpenChange={(o) => !o && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("loyalty.title")}</DialogTitle>
                </DialogHeader>
                {failed && !settings ? (
                    <div className="flex items-center gap-2 text-sm">
                        <span className="min-w-0 flex-1">{failed}</span>
                        <Button variant="outline" onClick={load}>{t("actions.retry")}</Button>
                    </div>
                ) : !settings ? (
                    <FieldsSkeleton count={4} />
                ) : (
                    <form className="flex min-w-0 flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
                        <p className={HINT}>{t("loyalty.hint")}</p>
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("loyalty.kind")}</span>
                            <Select aria-label={t("loyalty.kind")} value={kind} onValueChange={(v) => setKind(v as LoyaltyKind)} options={LOYALTY_KINDS.map((k) => ({ value: k, label: kindLabel[k] }))} />
                        </label>
                        {kind === "points" ? (
                            <>
                                <NumberField label={t("loyalty.perEuro")} value={perEuro} onChange={setPerEuro} ok={values.pointsPerEuro !== null} />
                                <NumberField label={t("loyalty.per100")} value={per100} onChange={setPer100} ok={values.centsPer100 !== null} hint={values.centsPer100 !== null ? t("loyalty.per100Hint", { value: props.money(values.centsPer100) }) : undefined} />
                                <NumberField label={t("loyalty.minRedeem")} value={minimum} onChange={setMinimum} ok={values.minRedeem !== null} />
                            </>
                        ) : null}
                        {kind === "stamps" ? (
                            <>
                                <NumberField label={t("loyalty.stampsFor")} value={target} onChange={setTarget} ok={values.stampsForReward !== null} hint={values.stampsForReward !== null ? t("loyalty.stampsHint", { count: values.stampsForReward, next: values.stampsForReward + 1 }) : undefined} />
                                <div className="flex min-w-0 flex-col gap-1 text-sm">
                                    <span className="font-medium">{t("loyalty.categories")}</span>
                                    <span className={HINT}>{categories.length === 0 ? t("loyalty.allCategories") : t("loyalty.someCategories")}</span>
                                    {categories.map((id) => (
                                        <div key={id} className="flex min-w-0 items-center gap-2">
                                            <span className="min-w-0 flex-1 truncate">{categoryName.get(id) ?? id}</span>
                                            <Button type="button" className={TOUCH} size="icon" variant="ghost" aria-label={t("loyalty.removeCategory", { name: categoryName.get(id) ?? "" })} onClick={() => setCategories(categories.filter((x) => x !== id))}>
                                                <X aria-hidden />
                                            </Button>
                                        </div>
                                    ))}
                                    {addable.length > 0 ? (
                                        <Select aria-label={t("loyalty.addCategory")} value="" placeholder={t("loyalty.addCategory")} onValueChange={(v) => v && setCategories([...categories, v])} options={addable.map((c) => ({ value: c.id, label: c.name }))} />
                                    ) : null}
                                </div>
                            </>
                        ) : null}
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("loyalty.group")}</span>
                            <Select
                                aria-label={t("loyalty.group")}
                                value={group}
                                disabled={settings.members > 0}
                                onValueChange={setGroup}
                                options={[{ value: "", label: t("loyalty.groupOwn") }, ...settings.venues.map((v) => ({ value: v.id, label: t("loyalty.groupWith", { name: v.name }) }))]}
                            />
                            <span className={HINT}>{settings.members > 0 ? t("loyalty.groupShared", { count: settings.members }) : t("loyalty.groupHint")}</span>
                        </label>
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={props.onClose}>{t("actions.cancel")}</Button>
                            <Button type="submit" aria-disabled={!ready || pending} className={ready ? undefined : "opacity-60"}>{t("actions.save")}</Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}

function NumberField(props: { label: string; value: string; onChange: (v: string) => void; ok: boolean; hint?: string }) {
    const t = useHospitalityT();
    return (
        <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{props.label}</span>
            <Input inputMode="numeric" value={props.value} onChange={(e) => props.onChange(e.target.value)} aria-invalid={!props.ok} />
            {!props.ok ? <span className="text-xs text-destructive">{t("errors.checkInput")}</span> : props.hint ? <span className={HINT}>{props.hint}</span> : null}
        </label>
    );
}
