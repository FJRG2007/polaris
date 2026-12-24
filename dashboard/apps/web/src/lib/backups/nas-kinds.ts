/**
 * The storage providers that are a network disk of the operator's own, in the
 * order Polaris prefers one to hold its copies: the ones a person connects a NAS
 * with, before a generic file transfer server. Cloud drives (Google Drive,
 * OneDrive, Dropbox) and buckets are somebody else's computer, and are never
 * picked for them.
 */
export const NAS_KINDS = [
    "unifi-unas",
    "synology",
    "qnap",
    "truenas",
    "smb",
    "nfs",
    "sftp",
    "webdav"
] as const;
