/**
 * Sending a ticket's bytes to a printer plugged into this device.
 *
 * The same paths the established web POS drivers take (Niels Leenheer's
 * WebUSBReceiptPrinter, WebSerialReceiptPrinter and WebBluetoothReceiptPrinter,
 * MIT): WebUSB writes to the printer interface's bulk OUT endpoint, Web Serial
 * to a serial port (a USB-serial printer, or a Bluetooth printer paired with the
 * system as a serial port), Web Bluetooth to the writable characteristic of the
 * printer's GATT service. Each is written against the smallest shape it needs,
 * so a test drives it with a fake device, and each says exactly how it failed:
 *
 * - `not-sent`: nothing reached the printer (not found, permission gone,
 *   another driver holds it, the first write was refused). Safe to retry.
 * - `unknown`: the write started and broke (unplugged mid-ticket, a timeout
 *   after bytes left). The ticket may be on paper, so it is never resent on
 *   its own - the queue marks it uncertain and a person decides.
 */

/** Why a send did not finish, in terms the screen can turn into an instruction. */
export type FailReason =
    /** The printer is not among the ones this browser was allowed, or is not plugged in / switched on. */
    | "not-found"
    /** The browser or the system refused access (permission withdrawn, policy). */
    | "denied"
    /** Another driver holds the printer (on Windows, the printer's own driver). */
    | "busy"
    /** It went away in the middle of a ticket. */
    | "disconnected"
    /** It stopped answering. */
    | "timeout"
    /** This browser cannot reach this kind of printer. */
    | "unsupported"
    /** A Bluetooth printer this browser can only reconnect after a tap. */
    | "needs-tap"
    /** The printer found has no way in that takes a ticket. */
    | "no-endpoint";

export class SendFailure extends Error {
    constructor(
        readonly outcome: "not-sent" | "unknown",
        readonly reason: FailReason,
        detail?: string
    ) {
        super(detail ?? reason);
        this.name = "SendFailure";
    }
}

export const WRITE_TIMEOUT_MS = 10_000;
export const USB_CHUNK = 4096;
export const SERIAL_CHUNK = 1024;
/** A BLE write longer than the link's MTU is refused; 180 fits the MTU Chrome negotiates, 20 fits the minimum (23 - 3). */
export const BLE_CHUNKS = [180, 20] as const;
export const BLE_PAUSE_MS = 20;

export function chunks(bytes: Uint8Array, size: number): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (let at = 0; at < bytes.length; at += size) out.push(bytes.subarray(at, Math.min(bytes.length, at + size)));
    return out;
}

/** The promise, or a SendFailure once `ms` pass; `sent` says whether bytes may have left already. */
export function withTimeout<T>(work: Promise<T>, ms: number, sent: boolean): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new SendFailure(sent ? "unknown" : "not-sent", "timeout")), ms);
        work.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error: unknown) => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function errorName(error: unknown): string {
    return error && typeof error === "object" && "name" in error ? String((error as { name: unknown }).name) : "";
}

/** A browser error, read as a failure: before any byte left it is not-sent, after it unknown. */
export function asFailure(error: unknown, sent: boolean): SendFailure {
    if (error instanceof SendFailure) return error;
    const name = errorName(error);
    const reason: FailReason =
        name === "SecurityError" || name === "NotAllowedError"
            ? "denied"
            : name === "NotFoundError"
              ? "not-found"
              : name === "InvalidStateError" || name === "NetworkError"
                ? sent
                    ? "disconnected"
                    : "busy"
                : "disconnected";
    return new SendFailure(sent ? "unknown" : "not-sent", reason, error instanceof Error ? error.message : undefined);
}

// WebUSB ------------------------------------------------------------------

export interface UsbEndpointLike {
    readonly endpointNumber: number;
    readonly direction: "in" | "out";
    readonly type: "bulk" | "interrupt" | "isochronous";
}

export interface UsbInterfaceLike {
    readonly interfaceNumber: number;
    readonly alternates: readonly { readonly interfaceClass: number; readonly endpoints: readonly UsbEndpointLike[] }[];
}

export interface UsbDeviceLike {
    readonly vendorId: number;
    readonly productId: number;
    readonly serialNumber?: string | null;
    readonly productName?: string | null;
    readonly manufacturerName?: string | null;
    readonly opened: boolean;
    readonly configuration: { readonly interfaces: readonly UsbInterfaceLike[] } | null;
    open(): Promise<void>;
    close(): Promise<void>;
    selectConfiguration(value: number): Promise<void>;
    claimInterface(number: number): Promise<void>;
    releaseInterface?(number: number): Promise<void>;
    transferOut(endpoint: number, data: Uint8Array): Promise<{ status: string; bytesWritten: number }>;
}

export interface UsbLike {
    getDevices(): Promise<UsbDeviceLike[]>;
    requestDevice(options: { filters: object[] }): Promise<UsbDeviceLike>;
}

/** USB class 7 is a printer. */
const PRINTER_CLASS = 7;

/** The interface and bulk OUT endpoint a ticket goes to: a printer-class interface first, any bulk OUT after. */
export function usbOutEndpoint(device: UsbDeviceLike): { interfaceNumber: number; endpoint: number } | null {
    const interfaces = device.configuration?.interfaces ?? [];
    for (const wantPrinter of [true, false]) {
        for (const item of interfaces) {
            for (const alternate of item.alternates) {
                if (wantPrinter && alternate.interfaceClass !== PRINTER_CLASS) continue;
                const out = alternate.endpoints.find((endpoint) => endpoint.direction === "out" && endpoint.type === "bulk");
                if (out) return { interfaceNumber: item.interfaceNumber, endpoint: out.endpointNumber };
            }
        }
    }
    return null;
}

export function usbMatches(device: UsbDeviceLike, pairing: { vendorId: number; productId: number; serialNumber?: string }): boolean {
    if (device.vendorId !== pairing.vendorId || device.productId !== pairing.productId) return false;
    return !pairing.serialNumber || !device.serialNumber || device.serialNumber === pairing.serialNumber;
}

export async function sendUsb(usb: UsbLike | undefined, pairing: { vendorId: number; productId: number; serialNumber?: string }, bytes: Uint8Array): Promise<void> {
    if (!usb) throw new SendFailure("not-sent", "unsupported");
    const device = (await usb.getDevices().catch(() => [])).find((candidate) => usbMatches(candidate, pairing));
    if (!device) throw new SendFailure("not-sent", "not-found");
    let sent = false;
    let claimed: number | null = null;
    try {
        if (!device.opened) await withTimeout(device.open(), WRITE_TIMEOUT_MS, false);
        if (!device.configuration) await device.selectConfiguration(1);
        const target = usbOutEndpoint(device);
        if (!target) throw new SendFailure("not-sent", "no-endpoint");
        await device.claimInterface(target.interfaceNumber);
        claimed = target.interfaceNumber;
        for (const chunk of chunks(bytes, USB_CHUNK)) {
            const result = await withTimeout(device.transferOut(target.endpoint, chunk), WRITE_TIMEOUT_MS, sent);
            if (result.status !== "ok" || result.bytesWritten === 0) throw new SendFailure(sent ? "unknown" : "not-sent", sent ? "disconnected" : "busy", `transfer ${result.status}`);
            sent = true;
        }
    } catch (error) {
        throw asFailure(error, sent);
    } finally {
        if (claimed !== null) await device.releaseInterface?.(claimed).catch(() => undefined);
        await device.close().catch(() => undefined);
    }
}

// Web Serial ----------------------------------------------------------------

export interface SerialInfoLike {
    readonly usbVendorId?: number;
    readonly usbProductId?: number;
    readonly bluetoothServiceClassId?: string | number;
}

export interface SerialPortLike {
    getInfo(): SerialInfoLike;
    open(options: { baudRate: number }): Promise<void>;
    close(): Promise<void>;
    readonly writable: WritableStream<Uint8Array> | null;
}

export interface SerialLike {
    getPorts(): Promise<SerialPortLike[]>;
    requestPort(options?: object): Promise<SerialPortLike>;
}

/** The Serial Port Profile: a Bluetooth printer paired with the system shows up as this. */
export const SPP_UUID = "00001101-0000-1000-8000-00805f9b34fb";

export interface SerialPairing {
    readonly usbVendorId?: number;
    readonly usbProductId?: number;
    readonly bluetoothServiceClassId?: string;
    readonly baudRate: number;
}

/**
 * The allowed port this pairing names. A port that says nothing about itself
 * (a built-in COM port) is found only when it is the one port allowed, so a
 * ticket never goes to the wrong one.
 */
export function findSerialPort(ports: readonly SerialPortLike[], pairing: SerialPairing): SerialPortLike | null {
    const named = pairing.usbVendorId !== undefined || pairing.bluetoothServiceClassId !== undefined;
    if (!named) return ports.length === 1 ? ports[0]! : null;
    return (
        ports.find((port) => {
            const info = port.getInfo();
            if (pairing.usbVendorId !== undefined) return info.usbVendorId === pairing.usbVendorId && info.usbProductId === pairing.usbProductId;
            return String(info.bluetoothServiceClassId ?? "") === pairing.bluetoothServiceClassId;
        }) ?? null
    );
}

export async function sendSerial(serial: SerialLike | undefined, pairing: SerialPairing, bytes: Uint8Array): Promise<void> {
    if (!serial) throw new SendFailure("not-sent", "unsupported");
    const port = findSerialPort(await serial.getPorts().catch(() => []), pairing);
    if (!port) throw new SendFailure("not-sent", "not-found");
    let sent = false;
    let opened = false;
    try {
        await withTimeout(port.open({ baudRate: pairing.baudRate }), WRITE_TIMEOUT_MS, false);
        opened = true;
        if (!port.writable) throw new SendFailure("not-sent", "no-endpoint");
        const writer = port.writable.getWriter();
        try {
            for (const chunk of chunks(bytes, SERIAL_CHUNK)) {
                await withTimeout(writer.ready, WRITE_TIMEOUT_MS, sent);
                await withTimeout(writer.write(chunk), WRITE_TIMEOUT_MS, sent);
                sent = true;
            }
            await withTimeout(writer.ready, WRITE_TIMEOUT_MS, sent);
        } finally {
            writer.releaseLock();
        }
    } catch (error) {
        throw asFailure(error, sent);
    } finally {
        if (opened) await port.close().catch(() => undefined);
    }
}

// Web Bluetooth ---------------------------------------------------------------

export interface BleCharacteristicLike {
    readonly properties: { readonly write: boolean; readonly writeWithoutResponse: boolean };
    writeValueWithResponse?(data: Uint8Array): Promise<void>;
    writeValueWithoutResponse?(data: Uint8Array): Promise<void>;
}

export interface BleServiceLike {
    readonly uuid: string;
    getCharacteristics(): Promise<BleCharacteristicLike[]>;
}

export interface BleServerLike {
    readonly connected: boolean;
    connect(): Promise<BleServerLike>;
    disconnect(): void;
    getPrimaryServices(): Promise<BleServiceLike[]>;
}

export interface BleDeviceLike {
    readonly id: string;
    readonly name?: string | null;
    readonly gatt?: BleServerLike | null;
}

export interface BluetoothLike {
    requestDevice(options: object): Promise<BleDeviceLike>;
    getDevices?(): Promise<BleDeviceLike[]>;
}

/**
 * The GATT services BLE receipt printers write tickets to, most common first:
 * 18F0 (the generic printer service of most 58/80 mm Bluetooth printers),
 * E7810A71 (seen next to it on the same printers), the ISSC/Microchip and
 * Nordic transparent-UART modules some brands build in, and FF00 / FEE7 / AE30
 * on unbranded models. A page may only touch services it named when the
 * printer was picked, which is why the list is long.
 */
export const BLE_PRINTER_SERVICES = [
    "000018f0-0000-1000-8000-00805f9b34fb",
    "e7810a71-73ae-499d-8c15-faa9aef0c3f2",
    "49535343-fe7d-4ae5-8fa9-9fafd205e455",
    "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
    "0000ff00-0000-1000-8000-00805f9b34fb",
    "0000fee7-0000-1000-8000-00805f9b34fb",
    "0000ae30-0000-1000-8000-00805f9b34fb"
] as const;

/** Devices picked during this page's life: a browser without `getDevices` can only reach these without a tap. */
const known = new Map<string, BleDeviceLike>();

export function rememberBluetooth(device: BleDeviceLike): void {
    known.set(device.id, device);
}

export function forgetBluetoothCache(): void {
    known.clear();
}

async function bluetoothDevice(bluetooth: BluetoothLike, deviceId: string): Promise<BleDeviceLike | null> {
    const cached = known.get(deviceId);
    if (cached) return cached;
    if (!bluetooth.getDevices) return null;
    const found = (await bluetooth.getDevices().catch(() => [])).find((device) => device.id === deviceId) ?? null;
    if (found) known.set(deviceId, found);
    return found;
}

/** The characteristic a ticket is written to: the first writable one of the first printer service the device has. */
export async function bleWriter(server: BleServerLike): Promise<BleCharacteristicLike | null> {
    const services = await server.getPrimaryServices();
    const ordered = [...services].sort((a, b) => rank(a.uuid) - rank(b.uuid));
    for (const service of ordered) {
        const characteristics = await service.getCharacteristics().catch(() => []);
        const writable = characteristics.find((item) => item.properties.write || item.properties.writeWithoutResponse);
        if (writable) return writable;
    }
    return null;
}

function rank(uuid: string): number {
    const index = (BLE_PRINTER_SERVICES as readonly string[]).indexOf(uuid.toLowerCase());
    return index === -1 ? BLE_PRINTER_SERVICES.length : index;
}

async function bleWrite(characteristic: BleCharacteristicLike, chunk: Uint8Array): Promise<void> {
    if (characteristic.properties.write && characteristic.writeValueWithResponse) return characteristic.writeValueWithResponse(chunk);
    if (characteristic.writeValueWithoutResponse) {
        await characteristic.writeValueWithoutResponse(chunk);
        await pause(BLE_PAUSE_MS);
        return;
    }
    throw new SendFailure("not-sent", "no-endpoint");
}

export async function sendBluetooth(bluetooth: BluetoothLike | undefined, pairing: { deviceId: string }, bytes: Uint8Array): Promise<void> {
    if (!bluetooth) throw new SendFailure("not-sent", "unsupported");
    const device = await bluetoothDevice(bluetooth, pairing.deviceId);
    if (!device) throw new SendFailure("not-sent", bluetooth.getDevices ? "not-found" : "needs-tap");
    if (!device.gatt) throw new SendFailure("not-sent", "no-endpoint");
    let sent = false;
    try {
        // A printer that cannot be connected to is switched off or out of range: nothing was sent.
        const server = device.gatt.connected
            ? device.gatt
            : await withTimeout(device.gatt.connect(), WRITE_TIMEOUT_MS, false).catch((error: unknown) => {
                  throw error instanceof SendFailure ? error : new SendFailure("not-sent", "not-found", error instanceof Error ? error.message : undefined);
              });
        const characteristic = await bleWriter(server);
        if (!characteristic) throw new SendFailure("not-sent", "no-endpoint");
        let size: number = BLE_CHUNKS[0];
        let at = 0;
        while (at < bytes.length) {
            const chunk = bytes.subarray(at, Math.min(bytes.length, at + size));
            try {
                await withTimeout(bleWrite(characteristic, chunk), WRITE_TIMEOUT_MS, sent);
            } catch (error) {
                // A first write refused as too long for the link: nothing printed, so try the minimum MTU.
                if (!sent && size !== BLE_CHUNKS[1] && !(error instanceof SendFailure)) {
                    size = BLE_CHUNKS[1];
                    continue;
                }
                throw error;
            }
            sent = true;
            at += chunk.length;
        }
    } catch (error) {
        throw asFailure(error, sent);
    }
}
