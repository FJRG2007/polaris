/**
 * A Hue light's brightness, color temperature and color, as the bridge's CLIP
 * v2 light resource carries them: `dimming.brightness` in percent,
 * `color_temperature.mirek` within `mirek_schema`, and `color.xy` in CIE xy.
 */

import type { DeviceWrite } from "./contract";
import { lightCommandOf } from "../device-kinds";
import type * as hue from "../integrations/hue-api";
import {
    hsToXy,
    kelvinToMireds,
    miredsToKelvin,
    type LightCommand,
    type LightSettings
} from "../light-kinds";

/** What the light can be set to and is set to, or null for one that only switches. */
export function hueLightSettings(light: hue.HueLight): LightSettings | null {
    if (!light.dimming) return null;
    const lit = light.on?.on === true;
    const schema = light.color_temperature?.mirek_schema;
    const mirek = light.color_temperature?.mirek ?? null;
    return {
        brightness: {
            level: lit ? Math.min(100, Math.max(0, Math.round(light.dimming.brightness))) : null
        },
        // The warmest end is the most mirek, so the kelvin range is the other way round.
        temperature:
            schema && schema.mirek_minimum < schema.mirek_maximum
                ? {
                      kelvin: lit && mirek ? miredsToKelvin(mirek) : null,
                      min: miredsToKelvin(schema.mirek_maximum),
                      max: miredsToKelvin(schema.mirek_minimum)
                  }
                : null,
        // The bridge says the color only as xy; which hue that is is not read back.
        color: light.color ? { hue: null, saturation: null } : null
    };
}

/** The light update body a command is. Setting a light switches it on. */
export function hueLightUpdate(command: LightCommand): hue.HueLightUpdate {
    const on = { on: true } as const;
    switch (command.action) {
        case "set-brightness":
            return { on, dimming: { brightness: Math.round(command.level) } };
        case "set-color-temp":
            return { on, color_temperature: { mirek: kelvinToMireds(command.kelvin) } };
        case "set-color": {
            const [x, y] = hsToXy(command.hue, command.saturation);
            return { on, color: { xy: { x, y } } };
        }
    }
}

/** Several writes to one light as one body: the last value of each wins, and a
 *  white and a color replace each other. */
export function hueBatchUpdate(writes: readonly DeviceWrite[]): hue.HueLightUpdate {
    let body: hue.HueLightUpdate = { on: { on: true } };
    for (const write of writes) {
        const light = lightCommandOf(write.command);
        const update: hue.HueLightUpdate = light ? hueLightUpdate(light) : { on: { on: true } };
        const { color, color_temperature, ...rest } = body;
        body = {
            ...rest,
            ...(color && !update.color_temperature ? { color } : {}),
            ...(color_temperature && !update.color ? { color_temperature } : {}),
            ...update
        };
    }
    return body;
}
