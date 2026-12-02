/**
 * Picking a printer plugged into this device, once, from the browser's own
 * chooser - the only way a page is ever allowed a USB device, a serial port or
 * a Bluetooth printer. Each must run from a tap. What comes back is the
 * pairing to keep, a name for the list, and a guess at the printer's language
 * and paper from what it says about itself, which the person can change.
 */

import * as transports from "./transports";
import { DEFAULT_BAUD, type Pairing } from "./pairings";

export interface Picked {
    readonly pairing: Pairing;
    readonly label: string;
    readonly commandSet: "escpos" | "star";
    readonly paper: "58" | "80" | null;
}

/** Star Micronics' USB vendor id. */
export const STAR_VENDOR = 0x0519;

const STAR_NAME = /^(star|tsp|sm-|mpop|mc-print|sp7)/i;

/** A printer naming itself "...58..." (MTP-58, POS-58, PT-58) is a 58 mm one; "...80..." an 80 mm one. */
export function paperFromName(name: string | null | undefined): "58" | "80" | null {
    if (!name) return null;
    if (/(^|\D)58(\D|$)/.test(name)) return "58";
    if (/(^|\D)80(\D|$)/.test(name)) return "80";
    return null;
}

export function hex4(value: number): string {
    return value.toString(16).padStart(4, "0").toUpperCase();
}

/** A user who closes the chooser picked nothing: that is not an error. */
function canceled(error: unknown): boolean {
    return error !== null && typeof error === "object" && "name" in error && (error as { name: string }).name === "NotFoundError";
}

export async function pickUsb(usb: transports.UsbLike): Promise<Picked | null> {
    let device: transports.UsbDeviceLike;
    try {
        device = await usb.requestDevice({ filters: [] });
    } catch (error) {
        if (canceled(error)) return null;
        throw error;
    }
    const name = [device.manufacturerName, device.productName].filter(Boolean).join(" ").trim();
    return {
        pairing: { transport: "usb", vendorId: device.vendorId, productId: device.productId, ...(device.serialNumber ? { serialNumber: device.serialNumber } : {}) },
        label: `USB ${name || `${hex4(device.vendorId)}:${hex4(device.productId)}`}`.slice(0, 120),
        commandSet: device.vendorId === STAR_VENDOR || STAR_NAME.test(device.productName ?? "") ? "star" : "escpos",
        paper: paperFromName(device.productName)
    };
}

export async function pickSerial(serial: transports.SerialLike, baudRate = DEFAULT_BAUD): Promise<Picked | null> {
    let port: transports.SerialPortLike;
    try {
        // Naming SPP lets a Bluetooth printer paired with the system be picked as a serial port (Chrome 117+ desktop, 138+ Android).
        port = await serial.requestPort({ allowedBluetoothServiceClassIds: [transports.SPP_UUID] });
    } catch (error) {
        if (canceled(error)) return null;
        throw error;
    }
    const info = port.getInfo();
    const usb = info.usbVendorId !== undefined;
    const bluetooth = !usb && info.bluetoothServiceClassId !== undefined;
    return {
        pairing: {
            transport: "serial",
            baudRate,
            ...(usb ? { usbVendorId: info.usbVendorId, usbProductId: info.usbProductId } : {}),
            ...(bluetooth ? { bluetoothServiceClassId: String(info.bluetoothServiceClassId) } : {})
        },
        label: usb ? `Serial USB ${hex4(info.usbVendorId!)}:${hex4(info.usbProductId ?? 0)}` : bluetooth ? "Bluetooth (serial)" : "Serial",
        commandSet: info.usbVendorId === STAR_VENDOR ? "star" : "escpos",
        paper: null
    };
}

export async function pickBluetooth(bluetooth: transports.BluetoothLike): Promise<Picked | null> {
    let device: transports.BleDeviceLike;
    try {
        device = await bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: [...transports.BLE_PRINTER_SERVICES] });
    } catch (error) {
        if (canceled(error)) return null;
        throw error;
    }
    transports.rememberBluetooth(device);
    const name = device.name?.trim() || "";
    return {
        pairing: { transport: "bluetooth", deviceId: device.id, name: name.slice(0, 200) },
        label: `Bluetooth ${name || device.id.slice(0, 8)}`.slice(0, 120),
        commandSet: STAR_NAME.test(name) ? "star" : "escpos",
        paper: paperFromName(name)
    };
}
