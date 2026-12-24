"use client";

/**
 * Choosing what your profile looks like.
 *
 * The whole card is a preview with controls under it, rather than a list of
 * settings with a preview somewhere else. Every one of these decisions is about
 * how something looks next to something else - a ring around your face over that
 * banner, your name on that plate - and a picker that shows a swatch cannot
 * answer that. So the card at the top is the real thing, drawn by the same
 * components that draw it on your profile, and it changes as each option is
 * pressed.
 *
 * Nothing here is sold, gated or earned. The whole reason it is a catalog
 * rather than an upload is that a catalog costs nothing to give everybody: no
 * moderation queue, no storage, and no way to put an arbitrary image beside your
 * name in a list of colleagues.
 *
 * Every option is a button rather than an entry in a dropdown, because the
 * answer is the picture on the button. A menu that says "Aurora" is a menu
 * somebody has to open five times to find out what five words mean. The
 * decorations go further and are a gallery of faces wearing them: they are
 * drawings, and a swatch of a drawing is not a smaller drawing.
 */

import * as core from "@polaris/core";
import { useMemo, useState } from "react";
import { Avatar } from "@/components/avatar";
import { runAction } from "@/lib/run-action";
import { saveProfileStyleAction } from "./actions";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Choice, Tile } from "./appearance-choice";
import { avatarUrl, bannerUrl } from "@/lib/avatar-url";
import { PictureEditor, usePicture } from "./avatar-card";
import { ProfileBanner } from "@/components/profile-banner";
import { BAND_CROP, FACE_CROP } from "@/components/image-cropper";
import { NameEffectPicker, NameFontPicker } from "./name-style-picker";
import { useProfileStyleRefresh } from "@/components/profile-style-store";
import { Camera, Image as ImageIcon, RotateCcw, Sparkles } from "lucide-react";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    ColorPicker,
    cn,
    settingType,
    Slider
} from "@polaris/ui";
import {
    frameCss,
    nameLookCss,
    nameplateCss,
    nameStyleClass,
    sheenCss,
    SHEEN_LAYER
} from "@/lib/profile-style-css";

/** The colors a background starts from when somebody turns one on, so the first
 *  thing they see is a band rather than black. */
const FIRST_COLOR = "#5b8def";
const SECOND_COLOR = "#a06bff";

type Background = "photo" | "solid" | "gradient";

/** A decoration's, a plate's or an effect's name in the reader's language; one
 *  this catalog does not know yet keeps the name @polaris/core gives it. */
function styleName(
    t: NamespaceTranslator<"account">,
    kind: "decorations" | "nameplates" | "effects",
    id: string,
    fallback: string
): string {
    const key = `appearance.${kind}.${id}`;
    return t.has(key) ? t(key) : fallback;
}

export function AppearanceCard({
    userId,
    name,
    hasPhoto,
    hasBanner,
    initial,
    unlocked = []
}: {
    userId: string;
    name: string;
    /** Whether there is a picture of their own behind each of the two handles,
     *  which is what decides whether there is anything to reframe or take away. */
    hasPhoto: boolean;
    hasBanner: boolean;
    initial: core.ProfileStyle;
    /** Year-in-review decorations this account has taken. */
    unlocked?: readonly string[];
}) {
    const t = useTranslations("account");
    const tc = useTranslations("common");
    const [style, setStyle] = useState<core.ProfileStyle>(initial);
    const [saved, setSaved] = useState<core.ProfileStyle>(initial);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [done, setDone] = useState(false);
    const refreshFaces = useProfileStyleRefresh();
    const photo = usePicture("/api/avatar", avatarUrl(userId), FACE_CROP);
    const banner = usePicture("/api/banner", bannerUrl(userId), BAND_CROP);
    const pictureError = photo.error || banner.error;

    const changed = useMemo(() => JSON.stringify(style) !== JSON.stringify(saved), [style, saved]);
    const background: Background = style.banner?.kind ?? "photo";
    const effect = core.effectOf(style.effect);
    const plate = core.nameplateOf(style.nameplate);
    const painted = core.nameLookOf(style.nameStyle);
    const frame = effect ? frameCss(effect) : null;
    const sheen = effect ? sheenCss(effect) : null;

    const set = (part: Partial<core.ProfileStyle>) => {
        setStyle((was) => ({ ...was, ...part }));
        setDone(false);
    };

    /** Turning a background on and off, and switching between its two kinds
     *  without losing the color already picked. */
    const setBackground = (kind: Background) => {
        if (kind === "photo") return set({ banner: null });
        const first =
            style.banner?.kind === "solid"
                ? style.banner.color
                : (style.banner?.from ?? FIRST_COLOR);
        if (kind === "solid") return set({ banner: { kind: "solid", color: first } });
        const second = style.banner?.kind === "gradient" ? style.banner.to : SECOND_COLOR;
        set({
            banner: {
                kind: "gradient",
                angle: style.banner?.kind === "gradient" ? style.banner.angle : 135,
                from: first,
                to: second
            }
        });
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("appearance.title")}</CardTitle>
                <p className={settingType.hint}>{t("pictures.personHint")}</p>
            </CardHeader>
            <CardBody className="flex flex-col gap-5">
                {/* Drawn by the same components your profile is drawn by, so what
                    is on this card is what other people will see rather than an
                    impression of it. */}
                <div
                    className={cn(
                        "relative overflow-hidden rounded-lg border border-border",
                        frame && "border-2"
                    )}
                    style={frame ?? undefined}
                >
                    {sheen ? (
                        // The light an effect walks across the card. Drawn over
                        // the band and the top of the body, which is what makes
                        // it read as light on a surface rather than as a stripe
                        // painted on one thing.
                        <span
                            aria-hidden="true"
                            className={SHEEN_LAYER} // enigma: not a panel - a layer of light crossing the card; nothing to dismiss and nothing behind it
                            style={sheen}
                        />
                    ) : null}
                    <div className="relative">
                        <ProfileBanner
                            person={{ id: userId, name }}
                            fill={style.banner}
                            className="h-24"
                        />
                        {/* Only over a banner that is actually a picture. With a
                            color or a gradient chosen, the uploaded one is not
                            what is on screen, and a handle to reframe something
                            invisible is a handle that does nothing anybody can
                            see. */}
                        {background === "photo" && (
                            <PictureEditor
                                label="banner"
                                icon={ImageIcon}
                                picture={banner}
                                exists={hasBanner}
                                radius="none"
                            />
                        )}
                    </div>
                    <div className="flex flex-col gap-2 p-4">
                        <div className="-mt-12 flex items-end gap-3">
                            {/* A flex box, so it is exactly the size of the face.
                                Left as a block it takes the line box of the image
                                inside it, which is a few pixels taller than the
                                circle - and the round handle laid over `inset-0`
                                then draws as an ellipse hanging below it. */}
                            <span className="relative flex w-fit rounded-full ring-4 ring-card">
                                <Avatar
                                    person={{ id: userId, name }}
                                    size={72}
                                    decoration={style.decoration}
                                    status={false}
                                />
                                <PictureEditor
                                    label="photo"
                                    icon={Camera}
                                    picture={photo}
                                    exists={hasPhoto}
                                    radius="full"
                                />
                            </span>
                        </div>
                        <p className="text-base font-semibold leading-tight">
                            <span
                                className={nameStyleClass(painted)}
                                style={painted ? nameLookCss(painted) : undefined}
                            >
                                {name}
                            </span>
                        </p>
                        {/* What a plate actually looks like: a row in a list, not
                            a pill on a card. It is the only place one is drawn,
                            so the preview has to be that place. */}
                        <span
                            className="flex w-56 max-w-full items-center gap-2 rounded-md px-2 py-1"
                            style={plate ? nameplateCss(plate) : undefined}
                        >
                            <Avatar
                                person={{ id: userId, name }}
                                size={24}
                                decoration={style.decoration}
                                status={false}
                            />
                            <span className={cn(settingType.body, "truncate")}>
                                <span
                                    className={nameStyleClass(painted)}
                                    style={painted ? nameLookCss(painted) : undefined}
                                >
                                    {name}
                                </span>
                            </span>
                        </span>
                    </div>
                </div>

                <section className="flex flex-col gap-2">
                    <Field
                        label={t("appearance.banner.label")}
                        hint={t("appearance.banner.hint")}
                    />
                    <div className="flex flex-wrap gap-1.5">
                        <Choice
                            chosen={background === "photo"}
                            onClick={() => setBackground("photo")}
                            label={t("appearance.banner.fromPhoto")}
                        />
                        <Choice
                            chosen={background === "solid"}
                            onClick={() => setBackground("solid")}
                            label={t("appearance.banner.oneColour")}
                        />
                        <Choice
                            chosen={background === "gradient"}
                            onClick={() => setBackground("gradient")}
                            label={t("appearance.banner.twoColours")}
                        />
                    </div>

                    {style.banner?.kind === "solid" ? (
                        <ColorPicker
                            className="max-w-sm"
                            label={t("appearance.banner.background")}
                            value={style.banner.color}
                            onChange={(color) => set({ banner: { kind: "solid", color } })}
                        />
                    ) : null}

                    {style.banner?.kind === "gradient" ? (
                        <div className="flex flex-col gap-3">
                            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                                <ColorPicker
                                    label={t("appearance.from")}
                                    value={style.banner.from}
                                    onChange={(from) =>
                                        set({
                                            banner: {
                                                ...(style.banner as core.BannerFill & {
                                                    kind: "gradient";
                                                }),
                                                from
                                            }
                                        })
                                    }
                                />
                                <ColorPicker
                                    label={t("appearance.to")}
                                    value={style.banner.to}
                                    onChange={(to) =>
                                        set({
                                            banner: {
                                                ...(style.banner as core.BannerFill & {
                                                    kind: "gradient";
                                                }),
                                                to
                                            }
                                        })
                                    }
                                />
                            </div>
                            <label className={cn(settingType.hint, "flex items-center gap-3")}>
                                {t("appearance.banner.angle")}
                                <Slider
                                    min={0}
                                    max={359}
                                    value={style.banner.angle}
                                    aria-label={t("appearance.banner.angleLabel")}
                                    format={(angle) => `${angle}°`}
                                    onValueChange={(angle) =>
                                        set({
                                            banner: {
                                                ...(style.banner as core.BannerFill & {
                                                    kind: "gradient";
                                                }),
                                                angle
                                            }
                                        })
                                    }
                                    className="max-w-xs flex-1"
                                />
                            </label>
                        </div>
                    ) : null}
                </section>

                <section className="flex flex-col gap-2">
                    <Field
                        label={t("appearance.decoration.label")}
                        hint={t("appearance.decoration.hint")}
                    />
                    {/* A gallery rather than a row of chips, because a decoration
                        is a drawing and the only useful way to choose between
                        fourteen drawings is to see them. Each tile is your own
                        face wearing the thing, drawn by the component that will
                        draw it in every list you appear in - so what is on the
                        tile is what other people get, not an impression of it. */}
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-1.5">
                        <Tile
                            chosen={!style.decoration}
                            onClick={() => set({ decoration: null })}
                            label={t("appearance.none")}
                        >
                            <Avatar
                                person={{ id: userId, name }}
                                size={44}
                                decoration={null}
                                status={false}
                            />
                        </Tile>
                        {core.AVATAR_DECORATIONS.filter(
                            (decoration) => !decoration.earned || unlocked.includes(decoration.id)
                        ).map((decoration) => (
                            <Tile
                                key={decoration.id}
                                chosen={style.decoration === decoration.id}
                                onClick={() => set({ decoration: decoration.id })}
                                label={styleName(t, "decorations", decoration.id, decoration.label)}
                                // Said out loud rather than left to be discovered
                                // one press at a time, for somebody choosing
                                // between them who does not want movement.
                                note={
                                    core.decorationMoves(decoration)
                                        ? t("appearance.decoration.moves")
                                        : undefined
                                }
                            >
                                <Avatar
                                    person={{ id: userId, name }}
                                    size={44}
                                    decoration={decoration.id}
                                    status={false}
                                />
                            </Tile>
                        ))}
                    </div>
                </section>

                <section className="flex flex-col gap-2">
                    <Field
                        label={t("appearance.nameplate.label")}
                        hint={t("appearance.nameplate.hint")}
                    />
                    <div className="flex flex-wrap gap-1.5">
                        <Choice
                            chosen={!style.nameplate}
                            onClick={() => set({ nameplate: null })}
                            label={t("appearance.none")}
                        />
                        {core.NAMEPLATES.map((entry) => (
                            <Choice
                                key={entry.id}
                                chosen={style.nameplate === entry.id}
                                onClick={() => set({ nameplate: entry.id })}
                                label={styleName(t, "nameplates", entry.id, entry.label)}
                            >
                                <span
                                    aria-hidden="true"
                                    className="h-4 w-6 shrink-0 rounded"
                                    style={{
                                        backgroundImage: `linear-gradient(${entry.angle}deg, ${entry.from}, ${entry.to})`
                                    }}
                                />
                            </Choice>
                        ))}
                    </div>
                </section>

                <section className="flex flex-col gap-2">
                    <Field
                        label={t("appearance.nameStyle.label")}
                        hint={t("appearance.nameStyle.hint")}
                    />
                    <NameEffectPicker
                        value={style.nameStyle}
                        onChange={(next) => set({ nameStyle: next })}
                    />
                </section>

                {/* Its own section rather than a row inside the one above,
                    because it is its own question: wanting a name in that
                    handwriting is not wanting a name that is a gradient, and
                    inside the color controls the face could only be chosen by
                    first choosing paint. */}
                <section className="flex flex-col gap-2">
                    <Field label={t("appearance.font.label")} hint={t("appearance.font.hint")} />
                    <NameFontPicker
                        value={style.nameStyle}
                        onChange={(next) => set({ nameStyle: next })}
                    />
                </section>

                <section className="flex flex-col gap-2">
                    <Field
                        label={t("appearance.effect.label")}
                        hint={t("appearance.effect.hint")}
                    />
                    <div className="flex flex-wrap gap-1.5">
                        <Choice
                            chosen={!style.effect}
                            onClick={() => set({ effect: null })}
                            label={t("appearance.none")}
                        />
                        {core.PROFILE_EFFECTS.map((entry) => (
                            <Choice
                                key={entry.id}
                                chosen={style.effect === entry.id}
                                onClick={() => set({ effect: entry.id })}
                                label={styleName(t, "effects", entry.id, entry.label)}
                            >
                                <span
                                    aria-hidden="true"
                                    className="size-4 shrink-0 rounded border"
                                    style={{
                                        borderColor: entry.frame?.from ?? "transparent",
                                        background: entry.sheen
                                            ? `linear-gradient(100deg, transparent 30%, ${entry.sheen}66 50%, transparent 70%)`
                                            : undefined
                                    }}
                                />
                            </Choice>
                        ))}
                    </div>
                </section>

                <div className="flex items-center justify-between gap-2">
                    {error || pictureError ? (
                        <p className={settingType.error}>{error || pictureError}</p>
                    ) : null}
                    {done && !error ? (
                        <p className={cn(settingType.body, "text-success")}>
                            {t("appearance.saved")}
                        </p>
                    ) : null}
                    <div className="ms-auto flex items-center gap-2">
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busy || core.styleIsPlain(style)}
                            onClick={() =>
                                set({
                                    banner: null,
                                    decoration: null,
                                    nameplate: null,
                                    effect: null,
                                    nameStyle: null
                                })
                            }
                        >
                            <RotateCcw className="size-4 shrink-0" />
                            {t("appearance.clearAll")}
                        </Button>
                        <Button
                            type="button"
                            disabled={busy || !changed}
                            onClick={async () => {
                                setBusy(true);
                                setError("");
                                setDone(false);
                                const going = style;
                                const result = await runAction(
                                    () => saveProfileStyleAction(going),
                                    setError
                                );
                                setBusy(false);
                                if (!result || result.error) {
                                    if (result?.error) setError(result.error);
                                    return;
                                }
                                setSaved(going);
                                setDone(true);
                                // Every other face of yours on the screen behind
                                // this card is still wearing what you saved last
                                // time; the store keeps an appearance for the
                                // session precisely because it does not change on
                                // its own.
                                refreshFaces();
                            }}
                        >
                            {busy ? tc("actions.saving") : tc("actions.save")}
                        </Button>
                    </div>
                </div>
            </CardBody>
        </Card>
    );
}

function Field({ label, hint }: { label: string; hint: string }) {
    return (
        <div className="flex flex-col gap-0.5">
            <span className={cn(settingType.body, "flex items-center gap-1.5 font-medium")}>
                <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
                {label}
            </span>
            <span className={settingType.hint}>{hint}</span>
        </div>
    );
}
