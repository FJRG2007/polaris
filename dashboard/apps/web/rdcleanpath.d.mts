/** Types for rdcleanpath.mjs, for the TypeScript that bundles it (the desktop app's gateway). */

import type { Socket } from "node:net";
import type { TLSSocket } from "node:tls";

export const RDCLEANPATH_VERSION: number;
export const MAX_REQUEST_BYTES: number;
export const CONNECT_TIMEOUT_MS: number;
export const RELAY_HIGH_WATER: number;
export const RELAY_LOW_WATER: number;

export interface RdCleanPathRequest {
    readonly version: number;
    readonly destination?: string;
    readonly proxyAuth?: string;
    readonly preconnectionBlob?: string;
    readonly x224?: Buffer;
}

export function wsaCode(error: unknown): number;
export function pduLength(buf: Buffer): number | null;
export function decodeRequest(buf: Buffer): RdCleanPathRequest;
export function encodeResponse(response: { x224: Buffer; certChain: readonly Buffer[]; serverAddr: string }): Buffer;
export function encodeError(error?: { errorCode?: number; httpStatus?: number; wsa?: number; tlsAlert?: number }): Buffer;
export function readTpkt(socket: Socket): Promise<Buffer>;
export function certChainOf(socket: TLSSocket): Buffer[];
export function startTls(socket: Socket): Promise<TLSSocket>;
export function rdpHandshake(socket: Socket, x224Request: Buffer): Promise<{ x224: Buffer; secure: TLSSocket; certChain: Buffer[] }>;
