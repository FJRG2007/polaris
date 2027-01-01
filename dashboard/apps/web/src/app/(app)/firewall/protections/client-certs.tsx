"use client";

/**
 * The certificates that open a scope: who has one, a new one for another device, and
 * taking one away. A new one is handed over once, right after it is made.
 */

import { Download, Plus } from "lucide-react";
import { downloadBytes } from "@/lib/download";
import { useConfirm } from "@/components/confirm-dialog";
import type { SearchField } from "@polaris/core/search-text";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useState, useTransition } from "react";
import { ListFilter, ListFilterEmpty, useListFilter } from "@/components/list-filter";
import {
    getClientCertsAction,
    issueClientCertAction,
    revokeClientCertAction
} from "../client-cert-actions";
import {
    CLIENT_CERT_DAYS,
    CLIENT_CERT_NAME_MAX,
    newCertSchema,
    type CertScope,
    type ClientCertRow,
    type IssuedCert
} from "@/lib/firewall/client-certs-schema";
import {
    Badge,
    Button,
    CopyButton,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    settingType,
    Skeleton,
    Textarea,
    useResetOnOpen
} from "@polaris/ui";

const FIELDS: readonly SearchField<ClientCertRow>[] = [{ text: (row) => row.name }];
const SOON_MS = 30 * 24 * 60 * 60 * 1000;
/** How many rows before a search is worth showing. */
const SEARCH_FROM = 8;

type State = "active" | "soon" | "expired" | "revoked";

function stateOf(row: ClientCertRow, now: number): State {
    if (row.revokedAt) return "revoked";
    const left = Date.parse(row.expiresAt) - now;
    return left <= 0 ? "expired" : left < SOON_MS ? "soon" : "active";
}

const BADGE = { active: "success", soon: "warning", expired: "neutral", revoked: "neutral" } as const;

export function ClientCerts({ scopeType, scopeId }: CertScope) {
    const t = useTranslations("firewall");
    const format = useDisplayFormat();
    const [rows, setRows] = useState<ClientCertRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    const [confirm, confirmElement] = useConfirm();
    const filter = useListFilter(rows ?? [], FIELDS);

    const load = useCallback(
        () =>
            getClientCertsAction({ scopeType, scopeId })
                .catch(() => ({ rows: undefined, error: t("errors.load") }))
                .then((answer) => {
                    if (answer.rows) setRows(answer.rows);
                    setError(answer.error ?? null);
                }),
        [scopeType, scopeId, t]
    );
    useEffect(() => void load(), [load]);

    const revoke = async (row: ClientCertRow) => {
        const ok = await confirm({
            title: t("clientCerts.revokeTitle", { name: row.name }),
            description: t("clientCerts.revokeBody"),
            confirmLabel: t("clientCerts.revoke"),
            danger: true
        });
        if (!ok) return;
        const before = rows;
        const at = new Date().toISOString();
        setRows((current) =>
            (current ?? []).map((each) => (each.id === row.id ? { ...each, revokedAt: at } : each))
        );
        const answer = await revokeClientCertAction({ scopeType, scopeId, id: row.id }).catch(() => ({
            error: t("clientCerts.errors.revoke")
        }));
        if (!answer.error) return;
        setRows(before);
        setError(answer.error);
    };

    const now = Date.now();
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                {(rows?.length ?? 0) >= SEARCH_FROM ? (
                    <div className="min-w-0 flex-[1_1_14rem]">
                        <ListFilter
                            value={filter.query}
                            onChange={filter.setQuery}
                            label={t("clientCerts.search")}
                        />
                    </div>
                ) : null}
                <Button type="button" size="sm" onClick={() => setAdding(true)}>
                    <Plus className="size-4" aria-hidden="true" />
                    {t("clientCerts.create")}
                </Button>
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            {rows === null ? (
                error ? null : (
                    <Skeleton className="h-16 w-full" />
                )
            ) : rows.length === 0 ? (
                <p className={settingType.hint}>{t("clientCerts.empty")}</p>
            ) : filter.shown.length === 0 ? (
                <ListFilterEmpty
                    query={filter.term}
                    className="break-words py-4 text-center text-sm text-muted-foreground"
                />
            ) : (
                <ul className="divide-y divide-border rounded-md border border-border">
                    {filter.shown.map((row) => {
                        const state = stateOf(row, now);
                        return (
                            <li key={row.id} className="flex items-center gap-3 px-3 py-2">
                                <div className="min-w-0 flex-1">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <span className="min-w-0 truncate text-sm" title={row.name}>
                                            {row.name}
                                        </span>
                                        <Badge variant={BADGE[state]}>
                                            {t(`clientCerts.states.${state}`)}
                                        </Badge>
                                    </div>
                                    <p className="truncate text-xs text-muted-foreground">
                                        {row.revokedAt
                                            ? t("clientCerts.revokedOn", {
                                                  date: format.date(row.revokedAt)
                                              })
                                            : t("clientCerts.until", {
                                                  date: format.date(row.expiresAt)
                                              })}
                                    </p>
                                </div>
                                {state === "active" || state === "soon" ? (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="shrink-0"
                                        onClick={() => void revoke(row)}
                                    >
                                        {t("clientCerts.revoke")}
                                    </Button>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            )}
            <NewCert
                scope={{ scopeType, scopeId }}
                open={adding}
                onClose={() => setAdding(false)}
                onIssued={() => void load()}
            />
            {confirmElement}
        </div>
    );
}

interface NewCertProps {
    readonly scope: CertScope;
    readonly open: boolean;
    readonly onClose: () => void;
    readonly onIssued: () => void;
}

function NewCert({ scope, open, onClose, onIssued }: NewCertProps) {
    const t = useTranslations("firewall");
    const [name, setName] = useState("");
    const [days, setDays] = useState<number>(365);
    const [ownKey, setOwnKey] = useState(false);
    const [request, setRequest] = useState("");
    const [issued, setIssued] = useState<IssuedCert | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, start] = useTransition();

    // Nothing of the last one stays behind, its key least of all.
    const clear = () => {
        setName("");
        setDays(365);
        setOwnKey(false);
        setRequest("");
        setIssued(null);
        setError(null);
    };
    useResetOnOpen(open, clear);
    const close = () => {
        clear();
        onClose();
    };

    const wanted = { ...scope, name, days, request: ownKey ? request : "" };
    const ready = newCertSchema.safeParse(wanted).success && (!ownKey || request.trim() !== "");
    const badRequest =
        ownKey && request.trim() !== "" && !newCertSchema.shape.request.safeParse(request).success;

    const create = () =>
        start(async () => {
            setError(null);
            const answer = await issueClientCertAction(wanted).catch(() => ({
                issued: undefined,
                error: t("clientCerts.errors.create")
            }));
            if (answer.issued) {
                setIssued(answer.issued);
                onIssued();
            } else setError(answer.error ?? t("clientCerts.errors.create"));
        });

    return (
        <Dialog open={open} onOpenChange={(next) => (next || pending ? undefined : close())}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>
                        {issued ? t("clientCerts.readyTitle") : t("clientCerts.create")}
                    </DialogTitle>
                </DialogHeader>
                {issued ? (
                    <Issued name={name} issued={issued} />
                ) : (
                    <form
                        id="new-client-cert"
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (ready && !pending) create();
                        }}
                    >
                        <label className="flex flex-col gap-1.5 text-sm">
                            <span>{t("clientCerts.name")} *</span>
                            <Input
                                autoFocus
                                value={name}
                                maxLength={CLIENT_CERT_NAME_MAX}
                                placeholder={t("clientCerts.namePlaceholder")}
                                onChange={(event) => setName(event.target.value)}
                            />
                        </label>
                        <div className="flex flex-col gap-1.5 text-sm">
                            <span>{t("clientCerts.lasts")}</span>
                            <Select
                                value={String(days)}
                                aria-label={t("clientCerts.lasts")}
                                options={CLIENT_CERT_DAYS.map((each) => ({
                                    value: String(each),
                                    label: t(`clientCerts.days.${each}`)
                                }))}
                                onValueChange={(next) => setDays(Number(next))}
                            />
                        </div>
                        {ownKey ? (
                            <label className="flex flex-col gap-1.5 text-sm">
                                <span>{t("clientCerts.request")} *</span>
                                <Textarea
                                    rows={6}
                                    value={request}
                                    spellCheck={false}
                                    className="font-mono text-xs"
                                    placeholder="-----BEGIN CERTIFICATE REQUEST-----"
                                    aria-invalid={badRequest}
                                    onChange={(event) => setRequest(event.target.value)}
                                />
                                {badRequest ? (
                                    <span className="text-xs text-danger">
                                        {t("clientCerts.errors.request")}
                                    </span>
                                ) : null}
                            </label>
                        ) : (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="self-start"
                                onClick={() => setOwnKey(true)}
                            >
                                {t("clientCerts.ownKey")}
                            </Button>
                        )}
                        {error ? (
                            <p role="alert" className="text-sm text-danger">
                                {error}
                            </p>
                        ) : null}
                    </form>
                )}
                <DialogFooter>
                    {issued ? (
                        <Button type="button" onClick={close}>
                            {t("clientCerts.done")}
                        </Button>
                    ) : (
                        <Button
                            type="submit"
                            form="new-client-cert"
                            disabled={pending}
                            aria-disabled={!ready}
                        >
                            {t("clientCerts.create")}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** What a new certificate is handed over as. */
function Issued({ name, issued }: { name: string; issued: IssuedCert }) {
    const t = useTranslations("firewall");
    const { certificate, bundle } = issued;
    const file = name.trim().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+/, "") || "polaris";
    const save = (body: BlobPart, type: string, ending: string) =>
        downloadBytes(new Blob([body], { type }), `${file}.${ending}`);
    return (
        <div className="flex flex-col gap-4 text-sm">
            <p className="text-muted-foreground">
                {t(bundle ? "clientCerts.readyBody" : "clientCerts.readyOwnKey")}
            </p>
            {bundle ? (
                <>
                    <div className="flex flex-col gap-1.5">
                        <span>{t("clientCerts.password")}</span>
                        <div className="flex min-w-0 items-center gap-2 rounded-md border border-border px-3 py-2">
                            <code className="min-w-0 flex-1 truncate font-mono" title={bundle.password}>{bundle.password}</code>
                            <CopyButton value={bundle.password} />
                        </div>
                    </div>
                    <Button
                        type="button"
                        className="self-start"
                        onClick={() =>
                            save(
                                Uint8Array.from(atob(bundle.pkcs12), (char) => char.charCodeAt(0)),
                                "application/x-pkcs12",
                                "p12"
                            )
                        }
                    >
                        <Download className="size-4" aria-hidden="true" />
                        {t("clientCerts.downloadDevice")}
                    </Button>
                    <p className={settingType.hint}>{t("clientCerts.forPrograms")}</p>
                </>
            ) : null}
            <div className="flex flex-wrap gap-2">
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => save(certificate, "application/x-pem-file", "crt")}
                >
                    {t("clientCerts.downloadCert")}
                </Button>
                {bundle ? (
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => save(bundle.key, "application/x-pem-file", "key")}
                    >
                        {t("clientCerts.downloadKey")}
                    </Button>
                ) : null}
            </div>
        </div>
    );
}
