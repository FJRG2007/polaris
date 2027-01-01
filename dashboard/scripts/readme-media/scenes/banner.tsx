/**
 * The banner at the top of the README: the Polaris mark, the promise, and three
 * screens of the product - a call in the middle, a deploy and Polar beside it.
 * Each screen is another scene in a frame of its own, so the banner changes when
 * the product does. It has its own size: a banner, not a screenshot.
 */

import { PolarisMark } from "@polaris/ui";
import { defineScene, type SceneContext } from "../runtime/scene";
import { PHONE_WIDTH, SceneWindow, windowsReady } from "../runtime/browser-frame";

const SCREEN = { width: 1440, height: 900 };

function tones(ctx: SceneContext) {
    return ctx.theme === "dark"
        ? { page: "#0d0b16", edge: "#34363c", text: "#f4f4f6", muted: "#a5a7b0", glow: 0.45 }
        : { page: "#f5f3fc", edge: "#d3d6db", text: "#17161c", muted: "#55575f", glow: 0.22 };
}

/** One screen, as a window floating over the banner. */
function Screen({
    ctx,
    scene,
    left,
    top,
    width,
    front = false
}: {
    ctx: SceneContext;
    scene: string;
    /** Placement in percentages of the stage, the height following the width. */
    left: number;
    top: number;
    width: number;
    front?: boolean;
}) {
    return (
        <div
            style={{
                position: "absolute",
                left: `${left}%`,
                top: `${top}%`,
                width: `${width}%`,
                aspectRatio: `${SCREEN.width} / ${SCREEN.height}`,
                display: "flex",
                borderRadius: 10,
                overflow: "hidden",
                zIndex: front ? 2 : 1,
                border: `1px solid ${tones(ctx).edge}`,
                boxShadow: front
                    ? "0 24px 60px rgb(0 0 0 / 0.45)"
                    : "0 14px 36px rgb(0 0 0 / 0.28)"
            }}
        >
            <SceneWindow ctx={ctx} scene={scene} {...SCREEN} title={scene} />
        </div>
    );
}

function Banner({ ctx }: { ctx: SceneContext }) {
    const tone = tones(ctx);
    const phone = window.innerWidth < PHONE_WIDTH;
    return (
        <div
            style={{
                height: "100dvh",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: phone ? 10 : 14,
                padding: phone ? "28px 16px 0" : "34px 40px 0",
                overflow: "hidden",
                textAlign: "center",
                color: tone.text,
                background: `radial-gradient(ellipse at 50% 100%, rgb(118 50 236 / ${tone.glow}), transparent 70%), ${tone.page}`
            }}
        >
            <div style={{ transform: `scale(${phone ? 1.3 : 1.8})`, marginBottom: phone ? 4 : 10 }}>
                <PolarisMark />
            </div>
            <div
                style={{
                    fontSize: phone ? 27 : 46,
                    fontWeight: 700,
                    letterSpacing: "-0.02em",
                    lineHeight: 1.1
                }}
            >
                {ctx.say("Your own cloud, on your own machines", "Tu nube, en tus propias máquinas")}
            </div>
            <div style={{ fontSize: phone ? 14 : 19, color: tone.muted }}>
                {ctx.say(
                    "Deploys, calls, chat, files, AI and your home. One install.",
                    "Despliegues, llamadas, chat, archivos, IA y casa. Una instalación."
                )}
            </div>
            <div style={{ position: "relative", flex: 1, width: "100%" }}>
                {phone ? (
                    <>
                        <Screen ctx={ctx} scene="deploy-project" left={-20} top={6} width={90} />
                        <Screen ctx={ctx} scene="polar" left={30} top={30} width={90} />
                        <Screen ctx={ctx} scene="call-meeting" left={2} top={54} width={96} front />
                    </>
                ) : (
                    <>
                        <Screen ctx={ctx} scene="deploy-project" left={-2} top={16} width={40} />
                        <Screen ctx={ctx} scene="polar" left={62} top={16} width={40} />
                        <Screen ctx={ctx} scene="call-meeting" left={23} top={5} width={54} front />
                    </>
                )}
            </div>
        </div>
    );
}

export const banner = defineScene({
    id: "banner",
    path: "/",
    frame: { desktop: { width: 1440, height: 640 }, mobile: { width: 390, height: 600 } },
    render: (ctx) => <Banner ctx={ctx} />,
    prepare: windowsReady
});
