"use client";

/**
 * The places alerts can be sent besides the bell and your mailbox: a chat
 * webhook or a phone number. Adding one only puts it on the list - it starts
 * routed nowhere until an event above is pointed at it, which is what keeps
 * "I added a webhook" from silently redirecting every alert you have.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
    AlreadyListed,
    LISTED_ROW_FOCUS,
    listedRowId,
    useRevealListed,
    useServerListed
} from "@/components/already-listed";
import { cn, settingType, useOptimisticToggle, useOptimisticRemove } from "@polaris/ui";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Plus, Send, Smartphone, Trash2, Webhook } from "lucide-react";
import type { DestinationView } from "@/lib/notifications/destinations";
import {
    ALERT_MIN_LEVELS,
    destinationInputSchema,
    WEBHOOK_FORMAT_LABEL,
    WEBHOOK_FORMATS,
    type AlertMinLevel
} from "@polaris/core";
import {
    createDestinationAction,
    deleteDestinationAction,
    destinationTakenAction,
    setDestinationEnabledAction,
    alertProjectsAction,
    setDestinationMinLevelAction,
    setDestinationProjectsAction,
    testDestinationAction
} from "./actions";
import {
    AsyncMultiSelect,
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    PhoneInput,
    Select,
    Switch
} from "@polaris/ui";

export function DestinationsCard({
    destinations,
    smsReady,
    byProject = false
}: {
    destinations: DestinationView[];
    smsReady: boolean;
    /** Whether this account has Deploy, whose alerts can be kept to some projects. */
    byProject?: boolean;
}) {
    const router = useRouter();
    const t = useTranslations("accountNotifications");
    const [adding, setAdding] = useState(false);
    const [testResult, setTestResult] = useState<{ id: string; error: string | null } | null>(null);
    const [pending, startTransition] = useTransition();
    const removal = useOptimisticRemove(destinations, (destination) => destination.id);
    // The floor each row shows, changed here first and put back if the save fails.
    const [floors, setFloors] = useState<Record<string, AlertMinLevel>>({});
    const [floorError, setFloorError] = useState<{ id: string; error: string } | null>(null);
    const levelOptions = ALERT_MIN_LEVELS.map((level) => ({
        value: level,
        label: t(`destinations.level.${level}`)
    }));

    function setFloor(id: string, previous: AlertMinLevel, next: AlertMinLevel) {
        if (next === previous) return;
        setFloorError(null);
        setFloors((current) => ({ ...current, [id]: next }));
        startTransition(async () => {
            const result = await setDestinationMinLevelAction({ id, minLevel: next });
            if (result.error) {
                setFloors((current) => ({ ...current, [id]: previous }));
                setFloorError({ id, error: result.error });
                return;
            }
            router.refresh();
        });
    }

    function test(id: string) {
        setTestResult(null);
        startTransition(async () => {
            const result = await testDestinationAction(id);
            setTestResult({ id, error: result.error ?? null });
            router.refresh();
        });
    }

    return (
        <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
                <div>
                    <CardTitle>{t("destinations.title")}</CardTitle>
                    <p className={settingType.hint}>{t("destinations.description")}</p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
                    <Plus className="size-4" />
                    {t("destinations.add")}
                </Button>
            </CardHeader>
            <CardBody className="p-0">
                {removal.items.length === 0 ? (
                    <p
                        className={cn(
                            settingType.body,
                            "px-4 py-6 text-center text-muted-foreground"
                        )}
                    >
                        {t("destinations.empty")}
                    </p>
                ) : (
                    <ul className="divide-y divide-border">
                        {removal.items.map((destination) => (
                            <li
                                key={destination.id}
                                id={listedRowId("destination", destination.id)}
                                tabIndex={-1}
                                className={cn("flex flex-col gap-1 px-4 py-3", LISTED_ROW_FOCUS)}
                            >
                                <div className="flex items-center justify-between gap-3">
                                    <div className="flex min-w-0 items-center gap-2">
                                        {destination.kind === "sms" ? (
                                            <Smartphone className="size-4 shrink-0 text-muted-foreground" />
                                        ) : (
                                            <Webhook className="size-4 shrink-0 text-muted-foreground" />
                                        )}
                                        <div className="min-w-0">
                                            <p
                                                className={cn(
                                                    settingType.body,
                                                    "truncate font-medium"
                                                )}
                                            >
                                                {destination.name}
                                            </p>
                                            <p className={cn(settingType.hint, "truncate")}>
                                                {destination.targetHint}
                                                {destination.format
                                                    ? ` - ${destination.format}`
                                                    : ""}
                                            </p>
                                        </div>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <Select
                                            className={cn(settingType.body, "h-8 w-36")}
                                            aria-label={t("destinations.levelLabel")}
                                            value={floors[destination.id] ?? destination.minLevel}
                                            onValueChange={(value) =>
                                                setFloor(
                                                    destination.id,
                                                    floors[destination.id] ?? destination.minLevel,
                                                    value as AlertMinLevel
                                                )
                                            }
                                            options={levelOptions}
                                        />
                                        {destination.status === "error" ? (
                                            <Badge variant="danger">
                                                {t("destinations.failing")}
                                            </Badge>
                                        ) : destination.status === "ok" ? (
                                            <Badge variant="success">
                                                {t("destinations.working")}
                                            </Badge>
                                        ) : null}
                                        <DestinationSwitch
                                            id={destination.id}
                                            enabled={destination.enabled}
                                        />
                                        <button
                                            type="button"
                                            aria-label={t("destinations.test")}
                                            title={t("destinations.test")}
                                            disabled={pending || !destination.enabled}
                                            onClick={() => test(destination.id)}
                                            className="rounded p-1 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                                        >
                                            <Send className="size-4" />
                                        </button>
                                        <button
                                            type="button"
                                            aria-label={t("destinations.remove")}
                                            title={t("destinations.remove")}
                                            onClick={() =>
                                                void removal.remove(
                                                    destination.id,
                                                    () => deleteDestinationAction(destination.id),
                                                    { onRemoved: () => router.refresh() }
                                                )
                                            }
                                            className="rounded p-1 text-muted-foreground transition-colors hover:text-danger"
                                        >
                                            <Trash2 className="size-4" />
                                        </button>
                                    </div>
                                </div>
                                {byProject ? <DestinationProjects destination={destination} /> : null}
                                {destination.kind === "sms" && !smsReady ? (
                                    <p className={cn(settingType.small, "text-warning")}>
                                        {t.rich("destinations.smsNotReady", {
                                            link: (chunks) => (
                                                <Link
                                                    key="link"
                                                    href="/admin/integrations/email"
                                                    className="underline"
                                                >
                                                    {chunks}
                                                </Link>
                                            )
                                        })}
                                    </p>
                                ) : null}
                                {floorError?.id === destination.id ? (
                                    <p className={settingType.error}>{floorError.error}</p>
                                ) : null}
                                {testResult?.id === destination.id ? (
                                    <p
                                        className={
                                            testResult.error
                                                ? settingType.error
                                                : cn(settingType.small, "text-success")
                                        }
                                    >
                                        {testResult.error ?? t("destinations.testSent")}
                                    </p>
                                ) : destination.lastError ? (
                                    <p className={settingType.error}>{destination.lastError}</p>
                                ) : destination.lastUsedAt ? (
                                    <p className={settingType.hint}>
                                        {t.rich("destinations.lastUsed", {
                                            time: (
                                                <RelativeTime
                                                    key="time"
                                                    iso={destination.lastUsedAt}
                                                />
                                            )
                                        })}
                                    </p>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </CardBody>

            {adding ? (
                <AddDestinationDialog
                    onClose={() => setAdding(false)}
                    onAdded={() => {
                        setAdding(false);
                        router.refresh();
                    }}
                />
            ) : null}
        </Card>
    );
}

const loadProjects = ({ query, cursor }: { query: string; cursor: string | null }) =>
    alertProjectsAction({ query, cursor });

/** The Deploy projects a destination is kept to, saved as they are picked. */
function DestinationProjects({ destination }: { destination: DestinationView }) {
    const t = useTranslations("accountNotifications");
    const [chosen, setChosen] = useState(() => destination.projects.map((project) => project.id));
    const [error, setError] = useState<string | null>(null);
    const labels = Object.fromEntries(
        destination.projects.map((project) => [
            project.id,
            project.name ?? t("destinations.projectGone")
        ])
    );

    async function save(next: string[]) {
        const before = chosen;
        setError(null);
        setChosen(next);
        const result = await setDestinationProjectsAction({
            id: destination.id,
            projectIds: next
        }).catch(() => ({ error: t("errors.notSaved") }));
        if (result.error) {
            setChosen(before);
            setError(result.error);
        }
    }

    return (
        <>
            <AsyncMultiSelect<{ id: string; name: string }>
                aria-label={t("destinations.projectsFor", { name: destination.name })}
                values={chosen}
                onValuesChange={(next) => void save(next)}
                selectedLabels={labels}
                load={loadProjects}
                cacheKey="alert-projects"
                itemValue={(project) => project.id}
                itemLabel={(project) => project.name}
                placeholder={t("destinations.allProjects")}
                searchPlaceholder={t("destinations.searchProjects")}
                emptyText={t("destinations.noProjects")}
                className={cn(settingType.body, "h-8 w-full sm:w-72")}
            />
            {error ? <p className={settingType.error}>{error}</p> : null}
        </>
    );
}

function AddDestinationDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
    const t = useTranslations("accountNotifications");
    const tc = useTranslations("common");
    const [pending, startTransition] = useTransition();
    const [kind, setKind] = useState<"webhook" | "sms">("webhook");
    const [label, setLabel] = useState("");
    const [url, setUrl] = useState("");
    const [format, setFormat] = useState<string>("auto");
    const [phone, setPhone] = useState("");
    const [phoneTouched, setPhoneTouched] = useState(false);
    const [botToken, setBotToken] = useState("");
    const [chatId, setChatId] = useState("");
    const [minLevel, setMinLevel] = useState<AlertMinLevel>("info");
    const [error, setError] = useState<string | null>(null);
    const telegram = kind === "webhook" && format === "telegram";

    /**
     * The form, as the schema wants it.
     *
     * Built here rather than inside `submit` so one thing decides both whether
     * the button works and what is sent. It was only built on the press, so an
     * empty form had a live Add button whose entire behavior was to turn itself
     * into a validation error - the reader was told to check a form they had not
     * filled in yet, about a field the message did not name.
     */
    // Telegram is asked for as the bot token and the chat it posts to, and sent
    // as the one URL the server already reads, checks and keeps encrypted.
    const target = telegram
        ? `https://api.telegram.org/bot${botToken.trim()}/sendMessage?chat_id=${encodeURIComponent(chatId.trim())}`
        : url.trim();
    const input =
        kind === "webhook"
            ? { kind, label: label.trim(), url: target, format, minLevel }
            : { kind, label: label.trim(), phone: phone.trim(), minLevel };
    const checked = destinationInputSchema.safeParse(input);
    const { reveal, onCloseAutoFocus } = useRevealListed();
    // Targets are stored encrypted, so the server compares them as they are typed;
    // creating refuses the same target again (`destinationWithTarget`).
    const listed = useServerListed(
        checked.success ? `${kind}\u0000${kind === "webhook" ? target : phone.trim()}` : null,
        () => destinationTakenAction(checked.success ? checked.data : null)
    );
    const listedLine = listed ? (
        <AlreadyListed
            name={listed.name}
            onShow={() => {
                reveal(listedRowId("destination", listed.id));
                onClose();
            }}
        />
    ) : null;

    function submit() {
        setError(null);
        const parsed = checked;
        if (!parsed.success) {
            setError(parsed.error.issues[0]?.message ?? t("destinations.checkForm"));
            return;
        }
        if (listed) return;
        startTransition(async () => {
            const result = await createDestinationAction(parsed.data);
            if (result.error) {
                setError(result.error);
                return;
            }
            onAdded();
        });
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
                <DialogHeader>
                    <DialogTitle>{t("destinations.dialog.title")}</DialogTitle>
                    <DialogDescription>{t("destinations.dialog.description")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        <span className="font-medium">{t("destinations.dialog.kind")}</span>
                        <Select
                            value={kind}
                            onValueChange={(value) => setKind(value as "webhook" | "sms")}
                            options={[
                                { value: "webhook", label: t("destinations.dialog.webhook") },
                                { value: "sms", label: t("destinations.dialog.sms") }
                            ]}
                        />
                    </label>
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        <span className="font-medium">{t("destinations.dialog.name")}</span>
                        <Input
                            value={label}
                            onChange={(event) => setLabel(event.target.value)}
                            placeholder={
                                kind === "sms"
                                    ? t("destinations.dialog.phonePlaceholder")
                                    : t("destinations.dialog.webhookPlaceholder")
                            }
                        />
                    </label>
                    {kind === "webhook" ? (
                        <>
                            {telegram ? (
                                <>
                                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                                        <span className="font-medium">
                                            {t("destinations.dialog.botToken")}
                                        </span>
                                        <Input
                                            type="password"
                                            autoComplete="off"
                                            value={botToken}
                                            onChange={(event) => setBotToken(event.target.value)}
                                        />
                                    </label>
                                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                                        <span className="font-medium">
                                            {t("destinations.dialog.chatId")}
                                        </span>
                                        <Input
                                            value={chatId}
                                            onChange={(event) => setChatId(event.target.value)}
                                            placeholder="-1001234567890"
                                        />
                                        {listedLine}
                                        <span className={settingType.hint}>
                                            {t("destinations.dialog.chatIdHint")}
                                        </span>
                                    </label>
                                </>
                            ) : (
                                <label className={cn(settingType.body, "flex flex-col gap-1")}>
                                    <span className="font-medium">
                                        {t("destinations.dialog.url")}
                                    </span>
                                    <Input
                                        value={url}
                                        onChange={(event) => setUrl(event.target.value)}
                                        placeholder="https://discord.com/api/webhooks/..."
                                    />
                                    {listedLine}
                                    <span className={settingType.hint}>
                                        {t("destinations.dialog.urlHint", {
                                            example:
                                                "https://api.telegram.org/bot<token>/sendMessage?chat_id=<chat id>"
                                        })}
                                    </span>
                                </label>
                            )}
                            <label className={cn(settingType.body, "flex flex-col gap-1")}>
                                <span className="font-medium">
                                    {t("destinations.dialog.format")}
                                </span>
                                <Select
                                    value={format}
                                    onValueChange={setFormat}
                                    options={[
                                        { value: "auto", label: t("destinations.dialog.detect") },
                                        ...WEBHOOK_FORMATS.map((entry) => ({
                                            value: entry,
                                            label:
                                                entry === "generic"
                                                    ? t("destinations.dialog.rawJson")
                                                    : WEBHOOK_FORMAT_LABEL[entry]
                                        }))
                                    ]}
                                />
                            </label>
                        </>
                    ) : (
                        <div className={cn(settingType.body, "flex flex-col gap-1")}>
                            <label htmlFor="destination-phone" className="font-medium">
                                {t("destinations.dialog.number")}
                            </label>
                            <PhoneInput
                                id="destination-phone"
                                value={phone}
                                onChange={setPhone}
                                showError={phoneTouched}
                                onBlur={() => setPhoneTouched(true)}
                            />
                            {listedLine}
                        </div>
                    )}
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        <span className="font-medium">{t("destinations.levelLabel")}</span>
                        <Select
                            value={minLevel}
                            onValueChange={(value) => setMinLevel(value as AlertMinLevel)}
                            options={ALERT_MIN_LEVELS.map((level) => ({
                                value: level,
                                label: t(`destinations.level.${level}`)
                            }))}
                        />
                    </label>
                    {error ? <p className={settingType.error}>{error}</p> : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" onClick={onClose} disabled={pending}>
                            {tc("actions.cancel")}
                        </Button>
                        {/* Held until the form is one the schema accepts, which is
                            the same check the press used to make - so the button
                            says what the press would have said, before it is
                            pressed. */}
                        <Button
                            onClick={submit}
                            disabled={pending || !checked.success || listed !== null}
                        >
                            {t("destinations.add")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** On or off for one destination: moves at once, back if the save fails. */
function DestinationSwitch({ id, enabled }: { id: string; enabled: boolean }) {
    const t = useTranslations("accountNotifications");
    const router = useRouter();
    const [on, toggle] = useOptimisticToggle(enabled, async (next) => {
        await setDestinationEnabledAction(id, next);
        router.refresh();
    });
    return (
        <Switch
            checked={on}
            onChange={toggle}
            aria-label={on ? t("destinations.switchOff") : t("destinations.switchOn")}
        />
    );
}
