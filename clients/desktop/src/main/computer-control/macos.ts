/**
 * macOS: a small helper of our own (`computer-helper/main.swift`) lists windows,
 * reads them through the accessibility interface and posts the input. The app
 * starts it, so the system's permissions are the app's, and it is signed with
 * the app.
 *
 * The screenshot is taken by the app itself (`grab`) and composed here, so only
 * the allowed parts are ever encoded.
 */

import { z } from "zod";
import { spawn } from "node:child_process";
import type { ComputerSystem } from "./system";
import type { Hands, StartApp } from "./engine";
import { helperClient, helperEye } from "./client";
import { compose, type Encode, type Frame } from "./pixels";
import { HeldInput, type ControlInput, type PixelRect } from "@/shared/remote-control";

export interface MacDeps {
    readonly helper: string;
    readonly onEscape: () => void;
    /** The helper would not take input. */
    readonly onLost: () => void;
    /** A picture of every display the area touches. */
    readonly grab: (area: PixelRect) => Promise<Frame[]>;
    readonly encode: Encode;
    readonly open: (path: string) => Promise<void>;
}

const startAppsSchema = z.array(z.object({ name: z.string(), path: z.string(), shortcut: z.string() }));

/** One event as the arguments of the helper's `input` request. */
export function macInput(event: ControlInput): (string | number)[] {
    switch (event.t) {
        case "move":
            return ["move", Math.round(event.x), Math.round(event.y)];
        case "button":
            return ["button", event.b, event.down ? "d" : "u"];
        case "wheel":
            return ["wheel", event.dx, event.dy];
        case "key":
            return ["key", event.code, event.down ? "d" : "u"];
    }
}

export function macSystem(deps: MacDeps): ComputerSystem {
    let closing = false;
    const client = helperClient(() => spawn(deps.helper, [], { windowsHide: true, stdio: "pipe" }), (event) => {
        if (event === "esc") deps.onEscape();
    });
    const eye = helperEye(client, async (area, maxWidth, parts, masks) => {
        const picture = compose(await deps.grab(area), area, maxWidth, parts, masks);
        return picture ? deps.encode(picture, Math.min(maxWidth, area.width)) : null;
    });

    const hands = (): Hands => {
        const held = new HeldInput();
        let failed = false;
        const send = async (...args: (string | number)[]) => {
            try {
                await client.request("input", ...args);
            } catch {
                failed = true;
                if (!closing) deps.onLost();
            }
        };
        const apply = (events: readonly ControlInput[]) => {
            for (const event of events) {
                held.note(event);
                void send(...macInput(event));
            }
        };
        const release = () => apply(held.release());
        return {
            // Screen points as they are, not a share of a shared screen.
            move: (x, y) => void send(...macInput({ t: "move", x, y })),
            apply,
            type: async (text) => {
                await send("text", Buffer.from(text, "utf8").toString("base64"));
                if (failed) throw new Error("the system would not take the text");
            },
            release,
            close: release
        };
    };

    const startApps = async (): Promise<StartApp[]> => {
        const parsed = startAppsSchema.safeParse(await client.request("apps"));
        return parsed.success ? parsed.data : [];
    };

    return {
        eye: () => eye,
        hands,
        startApps,
        launch: (found) => deps.open(found.shortcut),
        close: () => {
            closing = true;
            client.close();
        }
    };
}
