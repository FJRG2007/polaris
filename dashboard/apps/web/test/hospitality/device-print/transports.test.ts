/**
 * Sending a ticket over WebUSB, Web Serial and Web Bluetooth, against fake
 * devices that behave like the real ones do when things go wrong: chunked to
 * what each link takes, found again among the allowed devices, and every
 * failure read as "nothing sent, retry" or "may be on paper, never retry".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as tx from "@polaris-app/hospitality/src/device-print/transports";

const bytes = (length: number) => Uint8Array.from({ length }, (_, index) => index & 0xff);

function domError(name: string, message = name): Error {
    const error = new Error(message);
    error.name = name;
    return error;
}

async function failure(work: Promise<unknown>): Promise<tx.SendFailure> {
    const caught = await work.then(
        () => null,
        (error: unknown) => error
    );
    expect(caught).toBeInstanceOf(tx.SendFailure);
    return caught as tx.SendFailure;
}

// WebUSB ------------------------------------------------------------------

type FakeUsb = tx.UsbDeviceLike & { writes: Uint8Array[]; claimed: number[]; closed: number };

function usbDevice(over: Partial<{ vendorId: number; productId: number; serialNumber: string; interfaceClass: number; failAt: number; failWith: Error; claimError: Error; status: string }> = {}): FakeUsb {
    const writes: Uint8Array[] = [];
    const claimed: number[] = [];
    const device = {
        vendorId: over.vendorId ?? 0x0416,
        productId: over.productId ?? 0x5011,
        serialNumber: over.serialNumber ?? "SN1",
        productName: "POS-80",
        manufacturerName: "Xprinter",
        opened: false,
        configuration: {
            interfaces: [
                { interfaceNumber: 0, alternates: [{ interfaceClass: 3, endpoints: [{ endpointNumber: 9, direction: "out" as const, type: "bulk" as const }] }] },
                {
                    interfaceNumber: 1,
                    alternates: [
                        {
                            interfaceClass: over.interfaceClass ?? 7,
                            endpoints: [
                                { endpointNumber: 1, direction: "in" as const, type: "bulk" as const },
                                { endpointNumber: 2, direction: "out" as const, type: "bulk" as const }
                            ]
                        }
                    ]
                }
            ]
        },
        writes,
        claimed,
        closed: 0,
        open: vi.fn(async () => {
            device.opened = true;
        }),
        close: vi.fn(async () => {
            device.closed++;
        }),
        selectConfiguration: vi.fn(async () => undefined),
        claimInterface: vi.fn(async (number: number) => {
            if (over.claimError) throw over.claimError;
            claimed.push(number);
        }),
        releaseInterface: vi.fn(async () => undefined),
        transferOut: vi.fn(async (endpoint: number, data: Uint8Array) => {
            expect(endpoint).toBe(over.interfaceClass === 3 ? 9 : 2);
            if (over.failAt !== undefined && writes.length === over.failAt) throw over.failWith ?? domError("NetworkError", "A transfer error has occurred.");
            writes.push(data.slice());
            return { status: over.status ?? "ok", bytesWritten: data.length };
        })
    };
    return device as unknown as FakeUsb;
}

const usbWith = (...devices: tx.UsbDeviceLike[]): tx.UsbLike => ({ getDevices: async () => devices, requestDevice: async () => devices[0]! });
const USB_PAIRING = { vendorId: 0x0416, productId: 0x5011, serialNumber: "SN1" };

describe("WebUSB", () => {
    it("writes to the printer-class interface's bulk OUT endpoint in 4 KiB chunks, then lets the device go", async () => {
        const device = usbDevice();
        await tx.sendUsb(usbWith(device), USB_PAIRING, bytes(10_000));
        expect(device.claimed).toEqual([1]);
        expect(device.writes.map((w) => w.length)).toEqual([4096, 4096, 1808]);
        expect(Array.from(device.writes[2]!.slice(-1))).toEqual([(9999) & 0xff]);
        expect(device.releaseInterface).toHaveBeenCalledWith(1);
        expect(device.closed).toBe(1);
    });

    it("falls back to any bulk OUT endpoint on a printer that does not report the printer class", async () => {
        const device = usbDevice({ interfaceClass: 3 });
        (device.configuration!.interfaces as unknown as unknown[]).splice(1, 1);
        await tx.sendUsb(usbWith(device), USB_PAIRING, bytes(10));
        expect(device.claimed).toEqual([0]);
    });

    it("finds the paired printer among several by vendor, product and serial number", async () => {
        const other = usbDevice({ serialNumber: "SN2" });
        const mine = usbDevice();
        await tx.sendUsb(usbWith(other, mine), USB_PAIRING, bytes(3));
        expect(other.writes).toHaveLength(0);
        expect(mine.writes).toHaveLength(1);
    });

    it("says not-found and sends nothing when the printer is unplugged", async () => {
        const fail = await failure(tx.sendUsb(usbWith(), USB_PAIRING, bytes(3)));
        expect([fail.outcome, fail.reason]).toEqual(["not-sent", "not-found"]);
    });

    it("says unsupported in a browser without WebUSB", async () => {
        const fail = await failure(tx.sendUsb(undefined, USB_PAIRING, bytes(3)));
        expect([fail.outcome, fail.reason]).toEqual(["not-sent", "unsupported"]);
    });

    it("reads a refused claim (Windows' own driver holds it) as busy, nothing sent", async () => {
        const device = usbDevice({ claimError: domError("NetworkError", "Unable to claim interface.") });
        const fail = await failure(tx.sendUsb(usbWith(device), USB_PAIRING, bytes(3)));
        expect([fail.outcome, fail.reason]).toEqual(["not-sent", "busy"]);
        expect(device.closed).toBe(1);
    });

    it("reads a permission withdrawn as denied", async () => {
        const device = usbDevice({ claimError: domError("SecurityError") });
        const fail = await failure(tx.sendUsb(usbWith(device), USB_PAIRING, bytes(3)));
        expect([fail.outcome, fail.reason]).toEqual(["not-sent", "denied"]);
    });

    it("marks a ticket cut off by an unplug mid-print as unknown, so it is never resent blind", async () => {
        const device = usbDevice({ failAt: 1 });
        const fail = await failure(tx.sendUsb(usbWith(device), USB_PAIRING, bytes(9000)));
        expect([fail.outcome, fail.reason]).toEqual(["unknown", "disconnected"]);
        expect(device.writes).toHaveLength(1);
    });

    it("treats a stall on the first chunk as nothing printed", async () => {
        const device = usbDevice({ status: "stall" });
        const fail = await failure(tx.sendUsb(usbWith(device), USB_PAIRING, bytes(3)));
        expect(fail.outcome).toBe("not-sent");
    });
});

// Web Serial ----------------------------------------------------------------

function serialPort(info: tx.SerialInfoLike, over: Partial<{ failAt: number; openError: Error; hang: boolean }> = {}) {
    const writes: Uint8Array[] = [];
    let opened: { baudRate: number } | null = null;
    let closed = 0;
    const writable = new WritableStream<Uint8Array>({
        write(chunk) {
            if (over.hang) return new Promise(() => undefined);
            if (over.failAt !== undefined && writes.length === over.failAt) throw domError("NetworkError", "The device has been lost.");
            writes.push(chunk.slice());
        }
    });
    const port: tx.SerialPortLike = {
        getInfo: () => info,
        open: async (options) => {
            if (over.openError) throw over.openError;
            opened = options;
        },
        close: async () => {
            closed++;
        },
        get writable() {
            return opened ? writable : null;
        }
    };
    return { port, writes, opened: () => opened, closed: () => closed };
}

const serialWith = (...ports: tx.SerialPortLike[]): tx.SerialLike => ({ getPorts: async () => ports, requestPort: async () => ports[0]! });

describe("Web Serial", () => {
    it("opens the paired port at its speed and writes in 1 KiB chunks", async () => {
        const fake = serialPort({ usbVendorId: 0x0483, usbProductId: 0x5740 });
        await tx.sendSerial(serialWith(fake.port), { usbVendorId: 0x0483, usbProductId: 0x5740, baudRate: 19200 }, bytes(2500));
        expect(fake.opened()).toEqual({ baudRate: 19200 });
        expect(fake.writes.map((w) => w.length)).toEqual([1024, 1024, 452]);
        expect(fake.closed()).toBe(1);
    });

    it("finds a Bluetooth printer paired with the system by its serial service", async () => {
        const usb = serialPort({ usbVendorId: 1, usbProductId: 2 });
        const bt = serialPort({ bluetoothServiceClassId: tx.SPP_UUID });
        await tx.sendSerial(serialWith(usb.port, bt.port), { bluetoothServiceClassId: tx.SPP_UUID, baudRate: 9600 }, bytes(5));
        expect(usb.writes).toHaveLength(0);
        expect(bt.writes).toHaveLength(1);
    });

    it("uses a port that says nothing about itself only when it is the only one allowed", () => {
        const a = serialPort({}).port;
        const b = serialPort({}).port;
        expect(tx.findSerialPort([a], { baudRate: 9600 })).toBe(a);
        expect(tx.findSerialPort([a, b], { baudRate: 9600 })).toBeNull();
    });

    it("says not-found when the port is gone, and busy when another program has it open", async () => {
        let fail = await failure(tx.sendSerial(serialWith(), { usbVendorId: 1, usbProductId: 2, baudRate: 9600 }, bytes(5)));
        expect([fail.outcome, fail.reason]).toEqual(["not-sent", "not-found"]);
        const held = serialPort({ usbVendorId: 1, usbProductId: 2 }, { openError: domError("InvalidStateError", "The port is already open.") });
        fail = await failure(tx.sendSerial(serialWith(held.port), { usbVendorId: 1, usbProductId: 2, baudRate: 9600 }, bytes(5)));
        expect([fail.outcome, fail.reason]).toEqual(["not-sent", "busy"]);
    });

    it("marks a port lost mid-ticket as unknown", async () => {
        const fake = serialPort({ usbVendorId: 1, usbProductId: 2 }, { failAt: 1 });
        const fail = await failure(tx.sendSerial(serialWith(fake.port), { usbVendorId: 1, usbProductId: 2, baudRate: 9600 }, bytes(3000)));
        expect(fail.outcome).toBe("unknown");
        expect(fake.closed()).toBe(1);
    });

    describe("a printer that stops answering", () => {
        beforeEach(() => vi.useFakeTimers());
        afterEach(() => vi.useRealTimers());

        it("times out instead of hanging the till, as not sent when no byte was accepted", async () => {
            const fake = serialPort({ usbVendorId: 1, usbProductId: 2 }, { hang: true });
            const sending = failure(tx.sendSerial(serialWith(fake.port), { usbVendorId: 1, usbProductId: 2, baudRate: 9600 }, bytes(10)));
            await vi.advanceTimersByTimeAsync(tx.WRITE_TIMEOUT_MS + 10);
            const fail = await sending;
            expect([fail.outcome, fail.reason]).toEqual(["not-sent", "timeout"]);
        });
    });
});

// Web Bluetooth ---------------------------------------------------------------

function bleDevice(over: Partial<{ id: string; uuid: string; mtu: number; withResponse: boolean; failAt: number; connectError: Error }> = {}) {
    const writes: Uint8Array[] = [];
    let connected = false;
    const characteristic: tx.BleCharacteristicLike = {
        properties: { write: over.withResponse ?? false, writeWithoutResponse: !(over.withResponse ?? false) },
        writeValueWithResponse: async (data) => {
            writes.push(data.slice());
        },
        writeValueWithoutResponse: async (data) => {
            if (data.length > (over.mtu ?? 512) - 3) throw domError("NotSupportedError", "GATT operation failed for unknown reason.");
            if (over.failAt !== undefined && writes.length === over.failAt) throw domError("NetworkError", "GATT Server is disconnected.");
            writes.push(data.slice());
        }
    };
    const server: tx.BleServerLike = {
        get connected() {
            return connected;
        },
        connect: async () => {
            if (over.connectError) throw over.connectError;
            connected = true;
            return server;
        },
        disconnect: () => {
            connected = false;
        },
        getPrimaryServices: async () => [
            { uuid: "0000180a-0000-1000-8000-00805f9b34fb", getCharacteristics: async () => [] },
            { uuid: over.uuid ?? tx.BLE_PRINTER_SERVICES[0], getCharacteristics: async () => [{ properties: { write: false, writeWithoutResponse: false } }, characteristic] }
        ]
    };
    const device: tx.BleDeviceLike = { id: over.id ?? "dev-1", name: "MPT-II", gatt: server };
    return { device, writes };
}

describe("Web Bluetooth", () => {
    afterEach(() => tx.forgetBluetoothCache());

    it("writes to the printer service's writable characteristic in 180-byte chunks", async () => {
        const fake = bleDevice();
        const bluetooth: tx.BluetoothLike = { requestDevice: async () => fake.device, getDevices: async () => [fake.device] };
        await tx.sendBluetooth(bluetooth, { deviceId: "dev-1" }, bytes(400));
        expect(fake.writes.map((w) => w.length)).toEqual([180, 180, 40]);
    });

    it("drops to 20-byte writes when the link only has the minimum MTU, before anything printed", async () => {
        const fake = bleDevice({ mtu: 23 });
        const bluetooth: tx.BluetoothLike = { requestDevice: async () => fake.device, getDevices: async () => [fake.device] };
        await tx.sendBluetooth(bluetooth, { deviceId: "dev-1" }, bytes(50));
        expect(fake.writes.map((w) => w.length)).toEqual([20, 20, 10]);
    });

    it("uses writes with response when the printer offers them", async () => {
        const fake = bleDevice({ withResponse: true, uuid: "e7810a71-73ae-499d-8c15-faa9aef0c3f2" });
        const bluetooth: tx.BluetoothLike = { requestDevice: async () => fake.device, getDevices: async () => [fake.device] };
        await tx.sendBluetooth(bluetooth, { deviceId: "dev-1" }, bytes(200));
        expect(fake.writes.map((w) => w.length)).toEqual([180, 20]);
    });

    it("asks for a tap when this browser cannot list allowed devices and the printer was not picked on this page", async () => {
        const fail = await failure(tx.sendBluetooth({ requestDevice: async () => bleDevice().device }, { deviceId: "dev-1" }, bytes(5)));
        expect([fail.outcome, fail.reason]).toEqual(["not-sent", "needs-tap"]);
    });

    it("reaches a printer picked on this page without getDevices", async () => {
        const fake = bleDevice();
        tx.rememberBluetooth(fake.device);
        await tx.sendBluetooth({ requestDevice: async () => fake.device }, { deviceId: "dev-1" }, bytes(5));
        expect(fake.writes).toHaveLength(1);
    });

    it("says not-found for a printer switched off, and unknown for one lost mid-ticket", async () => {
        const off = bleDevice({ connectError: domError("NetworkError", "Bluetooth Device is no longer in range.") });
        let fail = await failure(tx.sendBluetooth({ requestDevice: async () => off.device, getDevices: async () => [off.device] }, { deviceId: "dev-1" }, bytes(5)));
        expect([fail.outcome, fail.reason]).toEqual(["not-sent", "not-found"]);
        tx.forgetBluetoothCache();
        const lost = bleDevice({ failAt: 1 });
        fail = await failure(tx.sendBluetooth({ requestDevice: async () => lost.device, getDevices: async () => [lost.device] }, { deviceId: "dev-1" }, bytes(400)));
        expect([fail.outcome, fail.reason]).toEqual(["unknown", "disconnected"]);
    });

    it("refuses a device with no writable printer service", async () => {
        const fake = bleDevice();
        const plain: tx.BleDeviceLike = { id: "dev-1", gatt: { ...fake.device.gatt!, connected: true, getPrimaryServices: async () => [] } };
        const fail = await failure(tx.sendBluetooth({ requestDevice: async () => plain, getDevices: async () => [plain] }, { deviceId: "dev-1" }, bytes(5)));
        expect([fail.outcome, fail.reason]).toEqual(["not-sent", "no-endpoint"]);
    });
});

describe("chunks", () => {
    it("splits on the size and keeps every byte in order", () => {
        const parts = tx.chunks(bytes(10), 4);
        expect(parts.map((p) => Array.from(p))).toEqual([
            [0, 1, 2, 3],
            [4, 5, 6, 7],
            [8, 9]
        ]);
        expect(tx.chunks(new Uint8Array(0), 4)).toEqual([]);
    });
});
