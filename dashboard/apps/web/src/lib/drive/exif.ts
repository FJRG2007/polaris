/**
 * The EXIF fields a file's details panel shows, read from the block an image
 * engine hands back (`sharp().metadata().exif`).
 *
 * A real IFD walk rather than a search through the bytes: EXIF is a TIFF
 * structure - a byte-order mark, then directories of 12-byte entries that point
 * at their values - and a camera name or a coordinate can only be read by
 * following those pointers. Anything malformed, out of range or of an
 * unexpected type is left out; nothing here throws on a hostile file.
 */

export interface ExifSummary {
    readonly make?: string;
    readonly model?: string;
    readonly lens?: string;
    /** "YYYY-MM-DD HH:MM:SS", as the camera wrote it (no zone). */
    readonly taken?: string;
    readonly exposure?: string;
    readonly aperture?: string;
    readonly iso?: number;
    readonly focalLength?: string;
    /** Decimal degrees; present only when the picture carries a position. */
    readonly gps?: { readonly latitude: number; readonly longitude: number };
}

const TAG = {
    make: 0x010f,
    model: 0x0110,
    exifIfd: 0x8769,
    gpsIfd: 0x8825,
    exposure: 0x829a,
    fNumber: 0x829d,
    iso: 0x8827,
    taken: 0x9003,
    focal: 0x920a,
    lens: 0xa434,
    latRef: 0x0001,
    lat: 0x0002,
    lonRef: 0x0003,
    lon: 0x0004
} as const;

/** Bytes per value of each TIFF field type. */
const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
/** Entries read per directory; a real one has a few dozen. */
const MOST_ENTRIES = 512;

interface Entry {
    readonly type: number;
    readonly count: number;
    /** Where the value starts, relative to the TIFF header. */
    readonly at: number;
}

class Reader {
    public constructor(
        private readonly view: DataView,
        private readonly little: boolean
    ) {}

    public get length(): number {
        return this.view.byteLength;
    }

    public u16(at: number): number | undefined {
        return at >= 0 && at + 2 <= this.view.byteLength ? this.view.getUint16(at, this.little) : undefined;
    }

    public u32(at: number): number | undefined {
        return at >= 0 && at + 4 <= this.view.byteLength ? this.view.getUint32(at, this.little) : undefined;
    }

    public byte(at: number): number {
        return this.view.getUint8(at);
    }

    /** One directory's entries, keyed by tag. */
    public directory(offset: number): Map<number, Entry> {
        const entries = new Map<number, Entry>();
        const count = this.u16(offset);
        if (count === undefined) return entries;
        for (let index = 0; index < Math.min(count, MOST_ENTRIES); index++) {
            const base = offset + 2 + index * 12;
            const tag = this.u16(base);
            const type = this.u16(base + 2);
            const values = this.u32(base + 4);
            if (tag === undefined || type === undefined || values === undefined) break;
            const size = (TYPE_SIZE[type] ?? 0) * values;
            if (size === 0) continue;
            const at = size <= 4 ? base + 8 : this.u32(base + 8);
            if (at === undefined || at + size > this.view.byteLength) continue;
            entries.set(tag, { type, count: values, at });
        }
        return entries;
    }

    public text(entry: Entry | undefined): string | undefined {
        if (!entry || entry.type !== 2) return undefined;
        let out = "";
        for (let index = 0; index < entry.count; index++) {
            const code = this.byte(entry.at + index);
            if (code === 0) break;
            out += String.fromCharCode(code);
        }
        // Control characters are not a camera's name; printable text only.
        const clean = out.replace(/[^\x20-\x7e -ÿ]/g, "").trim();
        return clean || undefined;
    }

    public rational(entry: Entry | undefined, index = 0): number | undefined {
        if (!entry || (entry.type !== 5 && entry.type !== 10) || index >= entry.count) return undefined;
        const at = entry.at + index * 8;
        const top = entry.type === 10 ? this.view.getInt32(at, this.little) : this.u32(at);
        const bottom = entry.type === 10 ? this.view.getInt32(at + 4, this.little) : this.u32(at + 4);
        if (top === undefined || bottom === undefined || bottom === 0) return undefined;
        return top / bottom;
    }

    public integer(entry: Entry | undefined): number | undefined {
        if (!entry) return undefined;
        if (entry.type === 3) return this.u16(entry.at);
        if (entry.type === 4) return this.u32(entry.at);
        return undefined;
    }
}

/** Where the TIFF header starts: after "Exif\0\0" when the block carries it. */
function tiffStart(bytes: Uint8Array): number {
    const exif = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
    return exif.every((value, index) => bytes[index] === value) ? 6 : 0;
}

function degrees(reader: Reader, value: Entry | undefined, ref: string | undefined): number | undefined {
    const d = reader.rational(value, 0);
    const m = reader.rational(value, 1);
    const s = reader.rational(value, 2);
    if (d === undefined || m === undefined || s === undefined) return undefined;
    const decimal = d + m / 60 + s / 3600;
    return ref === "S" || ref === "W" ? -decimal : decimal;
}

/** "1/250", "2s": how a shutter speed is read on a camera. */
function shutter(seconds: number | undefined): string | undefined {
    if (seconds === undefined || seconds <= 0) return undefined;
    if (seconds >= 1) return `${Number(seconds.toFixed(1))}s`;
    return `1/${Math.round(1 / seconds)}`;
}

/**
 * Read the summary out of an EXIF block. Answers an empty summary for anything
 * that is not one.
 */
export function readExif(block: Uint8Array | undefined): ExifSummary {
    if (!block || block.byteLength < 14) return {};
    const start = tiffStart(block);
    const view = new DataView(block.buffer, block.byteOffset + start, block.byteLength - start);
    if (view.byteLength < 8) return {};
    const mark = view.getUint16(0, false);
    if (mark !== 0x4949 && mark !== 0x4d4d) return {};
    const reader = new Reader(view, mark === 0x4949);
    if (reader.u16(2) !== 42) return {};
    const first = reader.u32(4);
    if (first === undefined) return {};

    const ifd0 = reader.directory(first);
    const exifAt = reader.integer(ifd0.get(TAG.exifIfd));
    const exif = exifAt !== undefined ? reader.directory(exifAt) : new Map<number, Entry>();
    const gpsAt = reader.integer(ifd0.get(TAG.gpsIfd));
    const gps = gpsAt !== undefined ? reader.directory(gpsAt) : new Map<number, Entry>();

    const latitude = degrees(reader, gps.get(TAG.lat), reader.text(gps.get(TAG.latRef)));
    const longitude = degrees(reader, gps.get(TAG.lon), reader.text(gps.get(TAG.lonRef)));
    const taken = reader.text(exif.get(TAG.taken));
    const fNumber = reader.rational(exif.get(TAG.fNumber));
    const focal = reader.rational(exif.get(TAG.focal));

    const summary: ExifSummary = {
        make: reader.text(ifd0.get(TAG.make)),
        model: reader.text(ifd0.get(TAG.model)),
        lens: reader.text(exif.get(TAG.lens)),
        taken: taken && /^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/.test(taken)
            ? taken.replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3")
            : undefined,
        exposure: shutter(reader.rational(exif.get(TAG.exposure))),
        aperture: fNumber ? `f/${Number(fNumber.toFixed(1))}` : undefined,
        iso: reader.integer(exif.get(TAG.iso)),
        focalLength: focal ? `${Number(focal.toFixed(1))} mm` : undefined,
        gps:
            latitude !== undefined && longitude !== undefined && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
                ? { latitude, longitude }
                : undefined
    };
    return Object.fromEntries(Object.entries(summary).filter(([, value]) => value !== undefined)) as ExifSummary;
}
