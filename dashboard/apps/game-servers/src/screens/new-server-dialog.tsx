"use client";

/**
 * Creating a server: which game, who it is for, and how many of them.
 *
 * The game is the first question because it changes the rest of them - a
 * Minecraft server has an edition and a world seed, an ARK server has a map and a
 * Steam id, a FiveM server has a key its owner had to go and get - and everything
 * that does not change is asked once, in the same place, for all of them: what it
 * is called, how big it is, which machine it goes on and what players will type to
 * reach it.
 *
 * How much memory it gets follows from the players it expects rather than from a
 * number nobody can calibrate, and the machine list says what each one has left so
 * a server is not put where it does not fit. The address is shown before it
 * exists, because "what will people type" is the question anyone creating a server
 * has next.
 *
 * Every rule checked here is checked again by the action, from the same schema.
 * This is what keeps a refusal on the form rather than on a container that has
 * already been built.
 */

import { type GameId, GAMES } from "@polaris/core";
import { useGameText, useSchemaText, type GameText } from "./game-text";
import { useRouter } from "next/navigation";
import * as arkAccess from "../lib/ark/access";
import * as world from "../lib/minecraft/world";
import { GamePicker } from "../components/game-picker";
import { expectedArkMemoryMb } from "../lib/ark/config";
import { isIdentifier } from "../lib/fivem/players";
import { expectedFivemMemoryMb } from "../lib/fivem/config";
import { isLicenseKey, KEYMASTER_URL, LICENSE_KEY_HINT } from "../lib/fivem/config";
import { ARK_MAPS, mapRequirementHint } from "@polaris/core";
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { isAddressRule, isPlayerName } from "../lib/minecraft/access";
import { createGameServerSchema, isModIdList } from "../lib/games-schema";
import { Gamepad2, Loader2, MemoryStick, RefreshCw, ShieldCheck, Users } from "lucide-react";
import { formatMemory } from "../lib/minecraft/blueprints";
import type { ServerTemplateView } from "../lib/game-templates";
import type { GameMachine } from "../lib/games-service";
import {
    createGameServerAction,
    expectedMemoryAction,
    gameMachineAction,
    gameMachineOptionsAction,
    gameSetupAction,
    listServerTemplatesAction,
    type GameSetup
} from "./actions";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Skeleton,
    Switch,
    cn
} from "@polaris/ui";
import {
    BlueprintFields,
    Choice,
    DEFAULT_SHAPE,
    LATEST,
    shapeError,
    type BlueprintShape
} from "../components/game-blueprint-fields";
import { hostUi } from "@polaris/app-host/client";
import { MapDownloadNotice, useMapDownload } from "./map-download";

const { CopyButton } = hostUi.copyButton;
const { PagedPicker } = hostUi.pagedPicker;

/** A password the operator did not have to invent, from the browser's own
 *  randomness rather than a round trip - it is a field they may still overwrite. */
function mintPassword(): string {
    return arkAccess.generateJoinPassword((size) => crypto.getRandomValues(new Uint8Array(size)));
}

export function NewServerDialog({ onClose }: { onClose: () => void }) {
    const t = useGameText("games");
    const schemaText = useSchemaText();
    const router = useRouter();
    const [pending, startTransition] = useTransition();
    const mapDownload = useMapDownload();
    const [setup, setSetup] = useState<GameSetup | null>(null);
    const [error, setError] = useState<string | null>(null);

    const [game, setGame] = useState<GameId>("minecraft");
    const [name, setName] = useState("");
    const [serverId, setServerId] = useState("local");
    const [maxPlayers, setMaxPlayers] = useState(20);
    const [concurrentPlayers, setConcurrentPlayers] = useState(8);
    const [subdomain, setSubdomain] = useState("");

    const [edition, setEdition] = useState<"java" | "bedrock">("java");
    const [crossplay, setCrossplay] = useState(false);
    /** The game this server plays and the map it plays it on, as one value: the
     *  same one the reset dialog holds, from the same fields. */
    const [shape, setShape] = useState<BlueprintShape>(DEFAULT_SHAPE);
    /** A server this person already built, when they are building another like it.
     *  Only the id travels: what is inside it is read on the server. */
    const [templateId, setTemplateId] = useState("");
    const [templates, setTemplates] = useState<ServerTemplateView[]>([]);
    const [ownerPlayer, setOwnerPlayer] = useState("");
    const [ownerAddress, setOwnerAddress] = useState("");

    const [map, setMap] = useState("TheIsland");
    const [sessionName, setSessionName] = useState("");
    const [joinPassword, setJoinPassword] = useState(mintPassword);
    const [ownerSteamId, setOwnerSteamId] = useState("");
    const [exclusiveJoin, setExclusiveJoin] = useState(true);
    const [mods, setMods] = useState("");

    const [licenseKey, setLicenseKey] = useState("");
    const [onesync, setOnesync] = useState<"on" | "legacy" | "off">("on");
    // The one thing a Hytale server is asked, because nothing else about it is
    // for Polaris to decide: the files belong to whoever owns the game and the
    // rest is defaults.
    const [hytaleMemory, setHytaleMemory] = useState("3G");
    /** Who the creator is as the game will know them - `license:...`, `discord:...`.
     *  Optional, because it is not something anybody can copy before they have
     *  connected once. See the schema for what an empty one means. */
    const [ownerIdentifier, setOwnerIdentifier] = useState("");

    // Offered rather than imposed: it is where this operator is right now, which is
    // where their own client would arrive from, and they can widen or replace it.
    useEffect(() => {
        if (setup?.yourAddress && ownerAddress.length === 0) setOwnerAddress(setup.yourAddress);
    }, [setup, ownerAddress]);

    // The player this operator already is, when they linked that game's account
    // to Polaris. Offered once per field: somebody who clears it to type another
    // name is not handed theirs back. A Java name is no gamertag, so Bedrock is
    // left to be typed.
    const prefilled = useRef(new Set<string>());
    useEffect(() => {
        const mine = setup?.yourAccounts;
        if (!mine) return;
        const offer = (
            field: string,
            value: string | null,
            empty: boolean,
            fill: (value: string) => void
        ) => {
            if (!value || !empty || prefilled.current.has(field)) return;
            prefilled.current.add(field);
            fill(value);
        };
        if (game === "minecraft" && edition === "java") {
            offer("minecraft", mine.minecraft, ownerPlayer.length === 0, setOwnerPlayer);
        } else if (game === "ark") {
            offer("steam", mine.steam, ownerSteamId.length === 0, setOwnerSteamId);
        } else if (game === "fivem") {
            offer(
                "discord",
                mine.discord && `discord:${mine.discord}`,
                ownerIdentifier.length === 0,
                setOwnerIdentifier
            );
        }
    }, [setup, game, edition, ownerPlayer, ownerSteamId, ownerIdentifier]);

    // What this person has saved, for the game they are creating. Read every time
    // the game changes rather than once, because a Minecraft template has no
    // business being offered on an ARK server.
    useEffect(() => {
        let active = true;
        void listServerTemplatesAction(game).then((loaded) => {
            if (!active) return;
            setTemplates(loaded.templates);
            setTemplateId("");
        });
        return () => {
            active = false;
        };
    }, [game]);

    useEffect(() => {
        let active = true;
        void gameSetupAction()
            .then((loaded) => {
                if (!active) return;
                setSetup(loaded);
                // Whatever this Polaris actually has. A picker that offered a game
                // whose manager is not installed would fail at the action.
                if (loaded.games.length > 0 && !loaded.games.includes("minecraft"))
                    setGame(loaded.games[0]!);
            })
            .catch(() => active && setError(t("create.machinesFailed")));
        return () => {
            active = false;
        };
    }, []);

    // What the chosen machine has free, measured - only that one, since asking
    // costs a round trip to it. The form stays answerable while it comes back,
    // and a failure leaves the choice with no figure under it.
    const [machine, setMachine] = useState<GameMachine | null>(null);
    useEffect(() => {
        let active = true;
        setMachine(null);
        void gameMachineAction(serverId)
            .then((measured) => active && setMachine(measured))
            .catch(() => undefined);
        return () => {
            active = false;
        };
    }, [serverId]);

    const offered = useMemo(
        () => GAMES.filter((entry) => setup?.games.includes(entry.id) ?? false),
        [setup]
    );

    /** The Minecraft figure, from the server: undefined while it is being asked
     *  for, null for an edition that runs no JVM. */
    const [minecraftMemory, setMinecraftMemory] = useState<string | null | undefined>(undefined);
    useEffect(() => {
        if (game !== "minecraft") return;
        let active = true;
        const timer = setTimeout(() => {
            void expectedMemoryAction({
                edition,
                blueprintId: shape.blueprintId,
                software: edition === "java" && shape.software ? shape.software : undefined,
                softwareSource: edition === "java" && shape.source ? shape.source : undefined,
                mapId: shape.mapId || undefined,
                packArchive: edition === "java" ? shape.pack?.id : undefined,
                crossplay,
                concurrentPlayers,
                serverId
            })
                .then((figure) => active && setMinecraftMemory(figure))
                .catch(() => undefined);
        }, 250);
        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [
        game,
        edition,
        shape.blueprintId,
        shape.software,
        shape.mapId,
        shape.pack?.id,
        crossplay,
        concurrentPlayers,
        serverId
    ]);
    const memory =
        game === "ark"
            ? formatMemory(expectedArkMemoryMb(concurrentPlayers))
            : game === "fivem"
              ? formatMemory(expectedFivemMemoryMb(concurrentPlayers))
              : minecraftMemory;

    // Crossplay is a Java server Bedrock can also join, so it cannot survive a
    // switch to a Bedrock one.
    useEffect(() => {
        if (edition === "bedrock") setCrossplay(false);
    }, [edition]);

    // Checked as it is typed, against the same rules the action re-checks: a name
    // the server would refuse is worth saying before a container is built for it.
    const playerError =
        ownerPlayer.trim().length === 0 || isPlayerName(edition, ownerPlayer)
            ? null
            : edition === "bedrock"
              ? t("create.errors.gamertag")
              : t("create.errors.javaName");
    const addressError =
        ownerAddress.trim().length === 0 || isAddressRule(ownerAddress)
            ? null
            : t("create.errors.address");
    const seedError = shapeError(shape);
    const steamIdError =
        ownerSteamId.trim().length === 0 || arkAccess.isSteamId(ownerSteamId)
            ? null
            : t("create.errors.steamId");
    const passwordError = arkAccess.isJoinPassword(joinPassword)
        ? null
        : arkAccess.JOIN_PASSWORD_HINT;
    const modsError =
        mods.trim().length === 0 || isModIdList(mods) ? null : t("create.errors.workshopIds");
    const licenseError =
        licenseKey.trim().length === 0 || isLicenseKey(licenseKey) ? null : LICENSE_KEY_HINT;
    const identifierError =
        ownerIdentifier.trim().length === 0 || isIdentifier(ownerIdentifier)
            ? null
            : t("create.errors.identifier");
    const onesyncError =
        game === "fivem" && maxPlayers > 32 && onesync === "off"
            ? t("create.errors.onesync")
            : null;
    const ready =
        name.trim().length > 0 &&
        (game === "ark"
            ? arkAccess.isSteamId(ownerSteamId) && passwordError === null && modsError === null
            : game === "fivem"
              ? isLicenseKey(licenseKey) && identifierError === null && onesyncError === null
              : isPlayerName(edition, ownerPlayer) &&
                isAddressRule(ownerAddress) &&
                seedError === null);

    const label = (subdomain.trim() || name.trim() || "server")
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "");
    const suffix = setup?.domainSuffixes[game] ?? null;
    const address = suffix ? `${label || "server"}${suffix}` : null;

    function submit(): void {
        setError(null);
        const common = {
            name: name.trim(),
            serverId,
            maxPlayers,
            concurrentPlayers,
            subdomain: subdomain.trim() || undefined
        };
        const parsed = createGameServerSchema.safeParse(
            game === "hytale"
                ? {
                      game: "hytale" as const,
                      ...common,
                      memory: hytaleMemory.trim() || undefined
                  }
                : game === "fivem"
                  ? {
                        game: "fivem" as const,
                        ...common,
                        licenseKey: licenseKey.trim(),
                        sessionName: sessionName.trim() || name.trim(),
                        ownerIdentifier: ownerIdentifier.trim() || undefined,
                        ownerLabel: ownerPlayer.trim() || undefined,
                        exclusiveJoin: exclusiveJoin && ownerIdentifier.trim().length > 0,
                        onesync
                    }
                  : game === "ark"
                    ? {
                          game: "ark" as const,
                          ...common,
                          map,
                          sessionName: sessionName.trim() || name.trim(),
                          joinPassword: joinPassword.trim(),
                          ownerSteamId: ownerSteamId.trim(),
                          ownerLabel: ownerPlayer.trim() || undefined,
                          exclusiveJoin,
                          mods: mods.trim() || undefined
                      }
                    : {
                          game: "minecraft" as const,
                          ...common,
                          ownerPlayer: ownerPlayer.trim(),
                          ownerAddress: ownerAddress.trim(),
                          edition,
                          crossplay,
                          templateId: templateId || undefined,
                          blueprintId: shape.blueprintId,
                          mapId: shape.mapId || undefined,
                          software: edition === "java" ? shape.software : undefined,
                          softwareSource:
                              edition === "java" ? shape.source || undefined : undefined,
                          packArchive: edition === "java" ? shape.pack?.id : undefined,
                          worldArchive: edition === "java" ? shape.world?.id : undefined,
                          version: shape.version.trim() || LATEST,
                          seed: shape.seed.trim() || undefined,
                          levelType: edition === "java" ? shape.levelType : undefined,
                          biome:
                              edition === "java" && world.usesBiome(shape.levelType)
                                  ? shape.biome
                                  : undefined
                      }
        );
        if (!parsed.success) {
            setError(
                schemaText(parsed.error.issues[0]?.message) ?? t("create.errors.checkDetails")
            );
            return;
        }
        startTransition(async () => {
            // The world first, when it is not on this instance yet, so the new
            // server does not wait for it with nothing on screen saying why.
            const mapId = "mapId" in parsed.data ? parsed.data.mapId : undefined;
            if (mapId && !(await mapDownload.prepare(mapId))) return;
            const result = await createGameServerAction(parsed.data);
            if (result.error || !result.installedAppId) {
                setError(result.error ?? t("create.errors.createFailed"));
                return;
            }
            router.push(`/game-servers/${result.installedAppId}`);
        });
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[90vh] overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Gamepad2 className="size-5" /> {t("create.newServer")}
                    </DialogTitle>
                </DialogHeader>

                <div className="flex flex-col gap-4">
                    {/* First, and always: it changes every question under it, and a
                        form whose shape depends on an answer buried further down is
                        a form people fill in twice. Asked as a picker rather than a
                        row of cards because the list of games only grows. */}
                    <div className="flex flex-col gap-2">
                        <span className="text-sm font-medium">{t("create.game")}</span>
                        {setup === null ? (
                            <Skeleton className="h-14 w-full" />
                        ) : (
                            <GamePicker games={offered} value={game} onChange={setGame} />
                        )}
                    </div>

                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{t("create.name")}</span>
                        <Input
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            placeholder={
                                game === "ark"
                                    ? // i18n-ignore: a map's own name
                                      "The Island"
                                    : game === "fivem"
                                      ? // i18n-ignore: the game's city, a proper name
                                        "Los Santos"
                                      : t("create.exampleName")
                            }
                        />
                    </label>

                    {game === "minecraft" ? (
                        <>
                            <div className="flex flex-col gap-2">
                                <span className="text-sm font-medium">
                                    {t("create.whoPlaysOnIt")}
                                </span>
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                                    <Choice
                                        selected={edition === "java" && !crossplay}
                                        onSelect={() => {
                                            setEdition("java");
                                            setCrossplay(false);
                                        }}
                                        title={t("create.java")}
                                        detail={t("create.javaDetail")}
                                    />
                                    <Choice
                                        selected={edition === "bedrock"}
                                        onSelect={() => setEdition("bedrock")}
                                        title={t("create.bedrock")}
                                        detail={t("create.bedrockDetail")}
                                    />
                                    <Choice
                                        selected={edition === "java" && crossplay}
                                        onSelect={() => {
                                            setEdition("java");
                                            setCrossplay(true);
                                        }}
                                        title={t("create.both")}
                                        detail={t("create.bothDetail")}
                                    />
                                </div>
                            </div>

                            {/* Above the blueprint, because picking one answers
                                most of what is below it. Nothing is hidden by
                                choosing a template: it fills the fields in and
                                they can all still be changed. */}
                            {templates.length > 0 && (
                                <label className="flex flex-col gap-1 text-sm">
                                    <span className="font-medium">
                                        {t("create.buildItLikeOneYou")}
                                    </span>
                                    <Select
                                        value={templateId}
                                        onValueChange={(id) => {
                                            setTemplateId(id);
                                            const picked = templates.find(
                                                (entry) => entry.id === id
                                            );
                                            if (!picked) return;
                                            setEdition(
                                                picked.edition === "bedrock" ? "bedrock" : "java"
                                            );
                                            setCrossplay(picked.crossplay);
                                            setConcurrentPlayers(picked.concurrentPlayers);
                                            setShape({
                                                ...shape,
                                                blueprintId:
                                                    picked.blueprintId || shape.blueprintId,
                                                mapId: picked.mapId,
                                                version: picked.version || shape.version
                                            });
                                        }}
                                        options={[
                                            {
                                                value: "",
                                                label: t("create.startFromABlueprintInstead")
                                            },
                                            ...templates.map((entry) => ({
                                                value: entry.id,
                                                label: t("create.blueprintOption", {
                                                    name: entry.name,
                                                    count: entry.settings
                                                })
                                            }))
                                        ]}
                                        aria-label={t("create.aServerYouSavedTo")}
                                    />
                                    <span className="text-xs text-muted-foreground">
                                        {templates.find((entry) => entry.id === templateId)
                                            ?.summary || t("create.itsSettingsAreAppliedOn")}
                                    </span>
                                </label>
                            )}

                            <BlueprintFields
                                edition={edition}
                                crossplay={crossplay}
                                value={shape}
                                onChange={setShape}
                            />
                        </>
                    ) : game === "hytale" ? (
                        <>
                            <label className="flex flex-col gap-1 text-sm">
                                <span className="font-medium">{t("create.memory")}</span>
                                <Input
                                    value={hytaleMemory}
                                    onChange={(event) => setHytaleMemory(event.target.value)}
                                    // i18n-ignore: an amount in the format the field takes
                                    placeholder="3G"
                                    className="font-mono"
                                    autoComplete="off"
                                    spellCheck={false}
                                />
                                <span className="text-xs text-muted-foreground">
                                    {t("create.howMuchTheServerMay")}
                                </span>
                            </label>
                            {/* Said before the server exists rather than after it
                                will not start: Hytale hands its server files to
                                the account that owns the game, so this is the one
                                step Polaris cannot do for anybody. */}
                            <p className="rounded-md border border-border bg-surface px-3 py-2 text-xs text-muted-foreground">
                                {t("create.hytaleGivesOutItsServer")}
                            </p>
                        </>
                    ) : game === "fivem" ? (
                        <>
                            <label className="flex flex-col gap-1 text-sm">
                                <span className="font-medium">{t("create.serverKey")}</span>
                                <Input
                                    value={licenseKey}
                                    onChange={(event) => setLicenseKey(event.target.value)}
                                    placeholder="cfxk_..."
                                    className="font-mono"
                                    autoComplete="off"
                                    spellCheck={false}
                                />
                                <span
                                    className={cn(
                                        "text-xs",
                                        licenseError ? "text-danger" : "text-muted-foreground"
                                    )}
                                >
                                    {licenseError ?? (
                                        <>
                                            {t.rich<ReactNode>("create.fivemKey", {
                                                link: (chunks) => (
                                                    <a
                                                        key="keymaster"
                                                        href={KEYMASTER_URL}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="text-primary hover:underline"
                                                    >
                                                        {chunks}
                                                    </a>
                                                )
                                            })}
                                        </>
                                    )}
                                </span>
                            </label>

                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <label className="flex flex-col gap-1 text-sm">
                                    <span className="font-medium">
                                        {t("create.nameInTheServerBrowser")}
                                    </span>
                                    <Input
                                        value={sessionName}
                                        onChange={(event) => setSessionName(event.target.value)}
                                        // i18n-ignore: the game's city, a proper name
                                        placeholder={name.trim() || "Los Santos"}
                                    />
                                    <span className="text-xs text-muted-foreground">
                                        {t("create.blankUsesTheNameAbove")}
                                    </span>
                                </label>
                                <label className="flex flex-col gap-1 text-sm">
                                    {/* i18n-ignore: FiveM's feature name */}
                                    <span className="font-medium">OneSync</span>
                                    <Select
                                        value={onesync}
                                        onValueChange={(value) =>
                                            setOnesync(value as "on" | "legacy" | "off")
                                        }
                                        options={[
                                            { value: "on", label: t("create.on") },
                                            { value: "legacy", label: t("create.legacy") },
                                            { value: "off", label: t("create.off") }
                                        ]}
                                        // i18n-ignore: FiveM's feature name
                                        aria-label="OneSync"
                                    />
                                    <span
                                        className={cn(
                                            "text-xs",
                                            onesyncError ? "text-danger" : "text-muted-foreground"
                                        )}
                                    >
                                        {onesyncError ?? t("create.whatEverythingAbove32Slots")}
                                    </span>
                                </label>
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <label className="flex flex-col gap-1 text-sm">
                                    <span className="font-medium">{t("create.map")}</span>
                                    <Select
                                        value={map}
                                        onValueChange={setMap}
                                        options={ARK_MAPS.map((entry) => ({
                                            value: entry.value,
                                            label: entry.label
                                        }))}
                                    />
                                    <span className="text-xs text-muted-foreground">
                                        {mapRequirementHint(
                                            ARK_MAPS.find((entry) => entry.value === map)
                                        )}
                                    </span>
                                </label>
                                <label className="flex flex-col gap-1 text-sm">
                                    <span className="font-medium">
                                        {t("create.nameInTheServerBrowser")}
                                    </span>
                                    <Input
                                        value={sessionName}
                                        onChange={(event) => setSessionName(event.target.value)}
                                        // i18n-ignore: a map's own name
                                        placeholder={name.trim() || "The Island"}
                                    />
                                    <span className="text-xs text-muted-foreground">
                                        {t("create.blankUsesTheNameAbove")}
                                    </span>
                                </label>
                            </div>

                            <label className="flex flex-col gap-1 text-sm">
                                <span className="font-medium">{t("create.mods")}</span>
                                <Input
                                    value={mods}
                                    onChange={(event) => setMods(event.target.value)}
                                    placeholder={t("create.steamWorkshopIdsCommaSeparated")}
                                />
                                <span
                                    className={cn(
                                        "text-xs",
                                        modsError ? "text-danger" : "text-muted-foreground"
                                    )}
                                >
                                    {modsError ?? t("create.optionalEveryPlayerNeedsThe")}
                                </span>
                            </label>
                        </>
                    )}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("create.playerSlots")}</span>
                            <Input
                                type="number"
                                min={1}
                                value={maxPlayers}
                                onChange={(event) => setMaxPlayers(Number(event.target.value))}
                            />
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("create.playingAtOnceUsually")}</span>
                            <Input
                                type="number"
                                min={1}
                                value={concurrentPlayers}
                                onChange={(event) =>
                                    setConcurrentPlayers(Number(event.target.value))
                                }
                            />
                        </label>
                    </div>

                    {memory !== null && (
                        <p className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-xs text-muted-foreground">
                            <MemoryStick className="size-4 shrink-0" />
                            <span>
                                {game === "ark" ? (
                                    <>
                                        {t.rich<ReactNode>("create.arkMemory", {
                                            count: concurrentPlayers,
                                            memory: memory ?? "",
                                            strong: (chunks) => (
                                                <strong key="memory" className="text-foreground">
                                                    {chunks}
                                                </strong>
                                            )
                                        })}
                                    </>
                                ) : game === "fivem" ? (
                                    <>
                                        {t.rich<ReactNode>("create.fivemMemory", {
                                            count: concurrentPlayers,
                                            memory: memory ?? "",
                                            strong: (chunks) => (
                                                <strong key="memory" className="text-foreground">
                                                    {chunks}
                                                </strong>
                                            )
                                        })}
                                    </>
                                ) : (
                                    <>
                                        {t.rich<ReactNode>("create.otherMemory", {
                                            count: concurrentPlayers,
                                            amount: () =>
                                                memory === undefined ? (
                                                    <Skeleton
                                                        key="memory"
                                                        className="inline-block h-3 w-10 align-middle"
                                                    />
                                                ) : (
                                                    <strong
                                                        key="memory"
                                                        className="text-foreground"
                                                    >
                                                        {memory}
                                                    </strong>
                                                )
                                        })}
                                    </>
                                )}
                            </span>
                        </p>
                    )}

                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{t("create.runsOn")}</span>
                        <PagedPicker<GameMachine>
                            read={gameMachineOptionsAction}
                            scope={{}}
                            cache="games:machines"
                            addServer
                            value={serverId}
                            onValueChange={(id) => setServerId(id)}
                            itemLabel={(entry) => machineLabel(t, entry)}
                            placeholder={t("create.machinePlaceholder")}
                            searchPlaceholder={t("create.machineSearch")}
                            emptyText={t("create.machineEmpty")}
                        />
                        {machine && (
                            <span className="flex items-center gap-1 text-xs text-muted-foreground">
                                <Users className="size-3" />
                                {machine.committedMb > 0
                                    ? t("create.committed", {
                                          memory: formatMemory(machine.committedMb)
                                      })
                                    : t("create.noOtherGameServerOn")}
                            </span>
                        )}
                    </label>

                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{t("create.address")}</span>
                        {address ? (
                            <>
                                <Input
                                    value={subdomain}
                                    onChange={(event) => setSubdomain(event.target.value)}
                                    placeholder={label || "survival"}
                                />
                                <span className="text-xs text-muted-foreground">
                                    {t.rich(
                                        game === "ark" || game === "fivem" || edition === "bedrock"
                                            ? "create.connectToPort"
                                            : "create.connectTo",
                                        {
                                            address: () => (
                                                <code key="address" className="font-mono">
                                                    {address}
                                                </code>
                                            )
                                        }
                                    )}
                                </span>
                            </>
                        ) : (
                            <span className="text-xs text-muted-foreground">
                                {t("create.noDomainIsConfiguredSo")}
                            </span>
                        )}
                    </label>

                    <div className="flex flex-col gap-2">
                        <span className="text-sm font-medium">{t("create.whoCanConnect")}</span>
                        {game === "fivem" ? (
                            <>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    <label className="flex flex-col gap-1 text-sm">
                                        <span className="text-muted-foreground">
                                            {t("create.yourPlayerIdentifier")}
                                        </span>
                                        <Input
                                            value={ownerIdentifier}
                                            onChange={(event) =>
                                                setOwnerIdentifier(event.target.value)
                                            }
                                            placeholder="discord:123456789012345678"
                                            className="font-mono"
                                            autoComplete="off"
                                            spellCheck={false}
                                        />
                                        <span
                                            className={cn(
                                                "text-xs",
                                                identifierError
                                                    ? "text-danger"
                                                    : "text-muted-foreground"
                                            )}
                                        >
                                            {identifierError ??
                                                t("create.optionalYourDiscordUserId")}
                                        </span>
                                    </label>
                                    <label className="flex flex-col gap-1 text-sm">
                                        <span className="text-muted-foreground">
                                            {t("create.yourNameOnTheList")}
                                        </span>
                                        <Input
                                            value={ownerPlayer}
                                            onChange={(event) => setOwnerPlayer(event.target.value)}
                                            placeholder={t("create.you")}
                                        />
                                        <span className="text-xs text-muted-foreground">
                                            {t("create.optionalAnIdentifierNamesNobody")}
                                        </span>
                                    </label>
                                </div>
                                <label className="flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2">
                                    <span className="flex flex-col gap-0.5 text-sm">
                                        <span className="font-medium">
                                            {t("create.onlyPlayersYouAddCan")}
                                        </span>
                                        <span className="text-xs text-muted-foreground">
                                            {ownerIdentifier.trim().length > 0
                                                ? t("create.everyoneElseIsTurnedAway")
                                                : t("create.needsYourIdentifierAboveA")}
                                        </span>
                                    </span>
                                    <Switch
                                        checked={exclusiveJoin && ownerIdentifier.trim().length > 0}
                                        onChange={setExclusiveJoin}
                                        disabled={ownerIdentifier.trim().length === 0}
                                        aria-label={t("create.onlyPlayersYouAddCan")}
                                    />
                                </label>
                            </>
                        ) : game === "ark" ? (
                            <>
                                <label className="flex flex-col gap-1 text-sm">
                                    <span className="text-muted-foreground">
                                        {t("create.joinPassword")}
                                    </span>
                                    <div className="flex items-center gap-1">
                                        <Input
                                            value={joinPassword}
                                            onChange={(event) =>
                                                setJoinPassword(event.target.value)
                                            }
                                            className="font-mono"
                                        />
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            onClick={() => setJoinPassword(mintPassword())}
                                            aria-label={t("create.generateAnotherPassword")}
                                            title={t("create.generateAnotherPassword")}
                                        >
                                            <RefreshCw className="size-4" />
                                        </Button>
                                        <CopyButton
                                            value={joinPassword}
                                            label={t("create.theJoinPassword")}
                                        />
                                    </div>
                                    <span
                                        className={cn(
                                            "text-xs",
                                            passwordError ? "text-danger" : "text-muted-foreground"
                                        )}
                                    >
                                        {passwordError ?? t("create.everyoneWhoJoinsTypesThis")}
                                    </span>
                                </label>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    <label className="flex flex-col gap-1 text-sm">
                                        <span className="text-muted-foreground">
                                            {t("create.yourSteamId")}
                                        </span>
                                        <Input
                                            value={ownerSteamId}
                                            onChange={(event) =>
                                                setOwnerSteamId(event.target.value)
                                            }
                                            placeholder="76561198000000000"
                                            inputMode="numeric"
                                        />
                                        <span
                                            className={cn(
                                                "text-xs",
                                                steamIdError
                                                    ? "text-danger"
                                                    : "text-muted-foreground"
                                            )}
                                        >
                                            {steamIdError ?? t("create.the17DigitNumberOn")}
                                        </span>
                                    </label>
                                    <label className="flex flex-col gap-1 text-sm">
                                        <span className="text-muted-foreground">
                                            {t("create.yourNameOnTheList")}
                                        </span>
                                        <Input
                                            value={ownerPlayer}
                                            onChange={(event) => setOwnerPlayer(event.target.value)}
                                            placeholder={t("create.you")}
                                        />
                                        <span className="text-xs text-muted-foreground">
                                            {t("create.optionalA17DigitNumber")}
                                        </span>
                                    </label>
                                </div>
                                <label className="flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2">
                                    <span className="flex flex-col gap-0.5 text-sm">
                                        <span className="font-medium">
                                            {t("create.onlyPlayersYouAddCan")}
                                        </span>
                                        <span className="text-xs text-muted-foreground">
                                            {t("create.onTopOfThePassword")}
                                        </span>
                                    </span>
                                    <Switch
                                        checked={exclusiveJoin}
                                        onChange={setExclusiveJoin}
                                        aria-label={t("create.onlyPlayersYouAddCan")}
                                    />
                                </label>
                            </>
                        ) : (
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <label className="flex flex-col gap-1 text-sm">
                                    <span className="text-muted-foreground">
                                        {edition === "bedrock"
                                            ? t("create.yourGamertag")
                                            : t("create.yourMinecraftUsername")}
                                    </span>
                                    <Input
                                        value={ownerPlayer}
                                        onChange={(event) => setOwnerPlayer(event.target.value)}
                                        placeholder={
                                            // i18n-ignore: the game's default player name
                                            edition === "bedrock" ? t("create.gamertag") : "Steve"
                                        }
                                    />
                                    {playerError && (
                                        <span className="text-xs text-danger">{playerError}</span>
                                    )}
                                </label>
                                <label className="flex flex-col gap-1 text-sm">
                                    <span className="text-muted-foreground">
                                        {t("create.connectingFrom")}
                                    </span>
                                    <Input
                                        value={ownerAddress}
                                        onChange={(event) => setOwnerAddress(event.target.value)}
                                        placeholder="203.0.113.9"
                                    />
                                    <span
                                        className={cn(
                                            "text-xs",
                                            addressError ? "text-danger" : "text-muted-foreground"
                                        )}
                                    >
                                        {addressError ?? t("create.addressHint")}
                                    </span>
                                </label>
                            </div>
                        )}
                        <p className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-xs text-muted-foreground">
                            <ShieldCheck className="size-4 shrink-0" />
                            <span>
                                {game === "ark"
                                    ? t("create.theServerStartsClosedA")
                                    : game === "fivem"
                                      ? t("create.itStartsWithAConsole")
                                      : t("create.theServerStartsClosedNobody")}
                            </span>
                        </p>
                    </div>

                    <MapDownloadNotice
                        status={mapDownload.status}
                        onRetry={submit}
                        retrying={pending}
                    />
                    {error && <p className="text-sm text-danger">{error}</p>}

                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" onClick={onClose} disabled={pending}>
                            {t("create.cancel")}
                        </Button>
                        <Button onClick={submit} disabled={pending || !ready}>
                            {pending && <Loader2 className="size-4 animate-spin" />}
                            {t("create.createServer")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** A machine with what it has left, so the choice is made on the figures. */
function machineLabel(
    t: GameText<"games">,
    machine: {
        name: string;
        memoryFreeBytes: number | null;
        memoryTotalBytes: number | null;
    }
): string {
    if (machine.memoryFreeBytes === null || machine.memoryTotalBytes === null) return machine.name;
    const free = Math.round(machine.memoryFreeBytes / (1024 * 1024 * 1024));
    const total = Math.round(machine.memoryTotalBytes / (1024 * 1024 * 1024));
    return t("create.machineMemory", { name: machine.name, free, total });
}
