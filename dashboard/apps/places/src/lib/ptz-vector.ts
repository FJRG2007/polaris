/**
 * Which way a camera is being asked to go, shared by the pad and the server.
 *
 * Each axis is -1, 0 or 1: the speed is the camera driver's business. Pan right
 * and tilt up are positive; a diagonal is both at once.
 */

export type Axis = -1 | 0 | 1;

export interface PtzAxes {
    readonly pan: Axis;
    readonly tilt: Axis;
    readonly zoom: Axis;
}

/** How far from the middle of the joystick, as a share of its radius, a press
 *  has to be before it means a direction. */
const DEAD_ZONE = 0.18;

export function sameAxes(a: PtzAxes, b: PtzAxes): boolean {
    return a.pan === b.pan && a.tilt === b.tilt && a.zoom === b.zoom;
}

export function isStill(axes: PtzAxes): boolean {
    return axes.pan === 0 && axes.tilt === 0 && axes.zoom === 0;
}

/** The eight-way direction of a point, measured from the joystick's middle in
 *  shares of its radius (screen coordinates: y grows downwards). Null in the
 *  dead zone. Never zooms. */
export function axesAt(x: number, y: number): PtzAxes | null {
    if (Math.hypot(x, y) < DEAD_ZONE) return null;
    // 0 is right, counted anticlockwise, in eighths of a turn.
    const octant = (Math.round(Math.atan2(-y, x) / (Math.PI / 4)) + 8) % 8;
    const pan: Axis = [1, 1, 0, -1, -1, -1, 0, 1][octant] as Axis;
    const tilt: Axis = [0, 1, 1, 1, 0, -1, -1, -1][octant] as Axis;
    return { pan, tilt, zoom: 0 };
}
