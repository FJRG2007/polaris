/**
 * A small EXIF block for tests: "Exif\0\0", then a little-endian TIFF whose
 * IFD0 holds Make ("Canon") and pointers to an EXIF IFD (DateTimeOriginal
 * "2026:07:01 12:30:00") and a GPS IFD (N 40 30' 0", W 3 45' 0").
 */
export function exifBlock(): Uint8Array {
    const bytes = new Uint8Array(400);
    const view = new DataView(bytes.buffer);
    const ascii = (at: number, text: string) => [...text].forEach((c, i) => (bytes[at + i] = c.charCodeAt(0)));
    ascii(0, "Exif\0\0");
    const t = 6;
    ascii(t, "II");
    view.setUint16(t + 2, 42, true);
    view.setUint32(t + 4, 8, true);

    let at = t + 8;
    const put = (index: number, tag: number, type: number, count: number, value: number) => {
        const base = at + 2 + index * 12;
        view.setUint16(base, tag, true);
        view.setUint16(base + 2, type, true);
        view.setUint32(base + 4, count, true);
        view.setUint32(base + 8, value, true);
    };

    view.setUint16(at, 3, true);
    put(0, 0x010f, 2, 6, 100);
    put(1, 0x8769, 4, 1, 150);
    put(2, 0x8825, 4, 1, 200);
    ascii(t + 100, "Canon\0");

    at = t + 150;
    view.setUint16(at, 1, true);
    put(0, 0x9003, 2, 20, 300);
    ascii(t + 300, "2026:07:01 12:30:00\0");

    at = t + 200;
    view.setUint16(at, 4, true);
    // Two-character ASCII values fit in the entry itself.
    put(0, 0x0001, 2, 2, 0);
    bytes[at + 2 + 8] = "N".charCodeAt(0);
    put(1, 0x0002, 5, 3, 330);
    put(2, 0x0003, 2, 2, 0);
    bytes[at + 2 + 24 + 8] = "W".charCodeAt(0);
    put(3, 0x0004, 5, 3, 354);
    const rationals = (offset: number, values: number[]) =>
        values.forEach((value, index) => {
            view.setUint32(t + offset + index * 8, value, true);
            view.setUint32(t + offset + index * 8 + 4, 1, true);
        });
    rationals(330, [40, 30, 0]);
    rationals(354, [3, 45, 0]);
    return bytes;
}
