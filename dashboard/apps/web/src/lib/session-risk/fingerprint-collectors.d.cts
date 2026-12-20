export const FONTS: readonly string[];
export function secure(): boolean;
export function digest(value: string): Promise<string>;
export function canvasPart(): string;
export function webglPart(): string;
export function fontsPart(): string;
export function hintsPart(): string;
export function screenPart(): string;
export function timezonePart(): string;
/** The visitor id's raw material, or null outside a secure context. */
export function collectVisitor(): Promise<string | null>;
