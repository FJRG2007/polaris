/**
 * What both the screens and the server agree on. No server imports: client
 * components read it.
 */

/** The identifier the published iPhone app carries (`mobile/ios/project.yml`). */
export const IOS_BUNDLE = "app.polaris.mobile";

/** Apple registers at most this many devices of each family in a membership year.
 *  https://developer.apple.com/help/account/devices/devices-overview */
export const APPLE_DEVICE_LIMIT = 100;

/** So that one member cannot use up the year's places. */
export const DEVICES_PER_MEMBER = 5;

export interface AccountView {
    readonly keyId: string;
    readonly issuerId: string;
    readonly teamId: string | null;
    readonly teamName: string | null;
    readonly bundleIdentifier: string | null;
    readonly certExpiresAt: string | null;
    readonly profileExpiresAt: string | null;
    readonly iphoneCount: number;
    readonly ipadCount: number;
    readonly memberDevices: number;
    readonly lastError: string | null;
}

export type InstallState =
    /** No Apple account has been entered. */
    | "off"
    /** This address is not HTTPS, which iOS will not install from. */
    | "insecure"
    /** No iPhone release has been published yet. */
    | "unpublished"
    /** This member has no device registered. */
    | "enroll"
    /** Apple has not finished registering the member's device. */
    | "processing"
    | "preparing"
    | "ready"
    | "failed";

export interface InstallView {
    readonly state: InstallState;
    readonly admin: boolean;
    readonly version: string | null;
    readonly installUrl: string | null;
    readonly devices: ReadonlyArray<{ id: string; product: string; status: string }>;
    /** Apple places taken this year, by family. */
    readonly iphoneCount: number;
    readonly ipadCount: number;
}
