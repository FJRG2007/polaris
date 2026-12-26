/** Where the viewer's pointer is on the helped computer's screen. Pure, for the tests. */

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
