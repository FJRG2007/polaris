/**
 * The viewer's mouse and keyboard as the events the helped computer types
 * (`supportInputEventSchema`). Pure, so the mapping is testable.
 */

/** Where a pointer is on the picture as fractions of it, or null on the letterbox around it. */
export function pointOnPicture(
    clientX: number,
    clientY: number,
    box: { left: number; top: number; width: number; height: number },
    picture: { width: number; height: number }
): [number, number] | null {
    if (!box.width || !box.height || !picture.width || !picture.height) return null;
    const scale = Math.min(box.width / picture.width, box.height / picture.height);
    const width = picture.width * scale;
    const height = picture.height * scale;
    const x = (clientX - box.left - (box.width - width) / 2) / width;
    const y = (clientY - box.top - (box.height - height) / 2) / height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return [x, y];
}

/** A key by its place on the keyboard, so the helper's layout never matters. */
export function keyByPlace(code: string): string | null {
    return /^[A-Za-z0-9]{1,24}$/.test(code) ? code : null;
}

/** Wheel movement in notches; zero when it is too small to count. */
export function notchesOf(delta: number, mode: number): number {
    const lines = mode === 1 ? delta : mode === 2 ? delta * 3 : delta / 40;
    const notches = Math.trunc(lines / 3);
    return Math.max(-20, Math.min(20, notches === 0 && Math.abs(lines) >= 1 ? Math.sign(lines) : notches));
}

export function buttonOf(value: number): 0 | 1 | 2 | null {
    return value === 0 || value === 1 || value === 2 ? value : null;
}
