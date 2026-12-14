# Drive end-to-end encryption: proposal

Status: in progress since 2026-11-29, off everywhere (`DRIVE_E2EE_DEFAULT_ON`
in `lib/drive/e2ee/policy.ts`, plus each account's own switch). See
"Implementation" at the end for what is built.

Owner decisions this starts from: the whole personal Drive becomes zero
knowledge (the server never sees a file's contents or its name); nothing the
person uses today is lost - previews, full-text search, viewers and editors,
streaming with seeking, sharing to people and by link, versions, sync, speed;
organization shelves opt in per shelf; there is **no organization or
administrator recovery** - a personal printable recovery kit is the way back.

## 1. What others did, and where they fall short

| Product                                       | Technique worth taking                                                                                                                              | Where it falls short                                                                                                                 |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| SpiderOak One / CrossClave                    | "No knowledge": nested scoped keys per folder and file [1]                                                                                          | ShareRooms publish the room's keys, so sharing ends no-knowledge [2]                                                                 |
| Proton Drive                                  | Node keys wrapped by the parent's; names under the parent key; 4 MB blocks with chained hashes signed by the uploader [3]                           | Drive searches names only; content search exists only in Mail, as a per-browser index [4][5]; 30 s-plus thumbnail loads reported [6] |
| MEGA                                          | Per-file keys, client-side thumbnails                                                                                                               | Five attacks by a malicious server, four practical, up to full file recovery, from unauthenticated key wrapping [7]                  |
| Cryptomator                                   | Vault on any storage; names under AES-SIV bound to the parent directory; 32 KiB AES-GCM chunks numbered in the AAD [8]                              | Tree shape and sizes visible; no sharing, no search                                                                                  |
| Filen                                         | 1 MB AES-256-GCM chunks, metadata sealed under the master key [9]                                                                                   | Its own whitepaper is marked out of date [10]                                                                                        |
| Internxt                                      | -                                                                                                                                                   | Audits found access to decrypted files and broken name encryption [11]                                                               |
| Sync.com, Tresorit, pCloud, Icedrive, Seafile | -                                                                                                                                                   | CCS 2024: serious flaws in four of five - folder injection, tampering, unauthenticated keys [12]                                     |
| Nextcloud E2EE                                | Per-folder metadata keys                                                                                                                            | Three severe attacks despite two audits [13]; encrypted folders absent from the web interface, no server search [14]                 |
| Keybase KBFS                                  | Folder keys rotated for future writes when a device is revoked [15]                                                                                 | Old content stays readable to the revoked device's past copies                                                                       |
| Peergos                                       | Cryptree (from Wuala): one capability serves people and secret links; hides names, sizes, thumbnails, tree shape; no convergent encryption [16][17] | Heavier reads; post-quantum gap for shares [17]                                                                                      |
| Skiff                                         | Documents and live co-editing under a per-document session key [18]                                                                                 | Shut down; shows encrypted co-editing works                                                                                          |
| Ente Photos                                   | All ML on the device (faces, CLIP search); the indexes are encrypted before they sync [19]                                                          | No face recognition on the web client [19]                                                                                           |
| Apple Advanced Data Protection                | iCloud Drive end to end; needs a recovery key or contact first; Apple cannot help after [20]                                                        | Web access is off by default once enabled [20]                                                                                       |

Lessons: authenticate every key wrap and every piece of metadata, bind
ciphertext to where it lives, sign what a server could inject, never let the
server choose a key, and do search and previews on the device - the products
that skipped that are the ones users call slow or limited.

## 2. Polaris today

- **Storage.** A personal drive is a credential-less `StorageConnection` on the
  instance's storage (`lib/personal-drive.ts`); drivers (local, SMB, SFTP, S3,
  Dropbox, Google Drive, OneDrive) offer `list`, `stat`, ranged `readStream`,
  `writeStream`. SMB has no ranged reads.
- **Thumbnails** are made on the server and cached on the instance's disk
  (`lib/drive-thumbnail.ts`).
- **Search** is by name: the loaded folder on the client, the subtree on the
  server (`api/drive/search`).
- **Viewers** already render in the browser (`drive/viewer/`).
- **Office.** `OfficeDocument.content` is a Yjs state, with `title` and
  `excerpt` in clear; `lib/office/live.ts` relays update bytes on an in-process
  bus; import and export run on the server.
- **Sharing.** Links store a token hash; password, expiry and download caps are
  enforced by `share-service.ts`. People shares go through `DriveAcl`.
- **Offline.** Renames, moves and bin actions queue in the browser
  (`offline-changes`) and replay idempotently.
- **Versions** do not exist yet (roadmap P0, `docs/drive-roadmap.md`).
- **Chat crypto to reuse:** the account key `AK` (Ed25519 + hybrid X25519 /
  ML-KEM-768 HPKE), its locks (OPAQUE password, device key, passkey PRF, QR),
  the key log, STREAM-style 64 KiB AES-256-GCM sealed files
  (`chat-crypto/src/file-content.ts`), the sealed device index and shared
  search segments (`docs/chat-e2ee-mls.md`).

## 3. Design

### 3.1 What the server keeps

Opaque blobs, sealed metadata, sizes (padded, 3.10), times, the tree's shape
as ids, who has access, and when blobs are read. Never a name, a content byte,
a thumbnail pixel, a search term or an unwrapped key.

### 3.2 Key hierarchy

```
DK   Drive key (per account): hybrid HPKE pair, its private half sealed under the
     Drive locks (password, device, passkey PRF, QR, recovery kit) - not under AK (3.13)
RK   root folder key: 32 random bytes, sealed to DK
FK   folder key: random, wrapped by the parent FK, AAD = (node id, parent id, key version)
CK   content key: random per file version, wrapped by the folder's FK, AAD = (node id, version id)
     never derived from the content (no convergent encryption, 3.12)
TK   thumbnail key = HKDF(CK, "polaris drive thumb v1")
NK   name: AES-256-GCM(FK, name || metadata, AAD = node id); lookup tag = HMAC(FK, normalized name)
IK   index key = HKDF(FK of the indexed scope, "polaris drive index v1" || epoch)
```

The cryptree / node-key structure of Wuala, Peergos and Proton [3][16]. A move
rewraps one key, whatever the subtree holds. The name tag lets the server refuse
a duplicate name without reading it (it leaks only that two names in one folder
are equal). Every wrap, manifest and block-hash list is signed by the writer's
Ed25519 key and checked against the key log, so a server can neither inject a
folder [12] nor swap a key [7].

### 3.3 Content format

The chat file format, extended with a header: format version, node and version
ids, a key commitment `HMAC(CK, "commit")` (AES-GCM does not commit to its key)
and the uploader's signature over the block hashes. Then 64 KiB chunks with
`nonce = counter || last-flag`, the STREAM construction of age and Tink
[21][22], carried in 4 MiB blocks [3] that upload in parallel and resume per
block. Chunk `i` sits at `header + i * (65536 + 16)`, so any byte range maps to
a ciphertext range with no lookup.

### 3.4 Streaming and seeking

A Service Worker answers the media element's Range requests: it fetches the
matching ciphertext range, opens those chunks and returns clear bytes. The
header is cached with the listing, so a seek costs the round trip it costs
today. SMB, with no ranged read, keeps today's server-side skipping.

### 3.5 Previews and thumbnails

Made on the uploading device: images through `OffscreenCanvas`, PDFs through
pdf.js page 1, videos from a frame at 10%, documents through the existing
viewers. Two sizes (256 and 1024 px), WebP, padded to a bucket, sealed under TK
beside the blob. Shape, EXIF date and duration go into the sealed metadata for
the photo timeline (`drive-media.ts`). A file without a thumbnail gets one from
the next device that lists its folder, the way Ente runs its ML [19].

### 3.6 Search

Exactly the chat shape:

- **On the device:** names of every listed folder plus text extracted from
  opened files (PDF text layer, docx, sheets, slides, markdown, code; OCR
  later), in an IndexedDB index sealed under a non-extractable key, like
  `sealed-search-index.ts`.
- **Shared segments:** a device that indexed part of a folder writes a segment
  (deflated terms and ids, padded to a power of two, 4-512 KiB) sealed under
  IK, so a new device or a person the folder is shared with searches
  everything without downloading every file. A removed member never holds the
  next epoch's IK.
- **Not searchable symmetric encryption.** SSE hands the server deterministic
  search tokens, and leakage-abuse attacks recover queries and contents from
  those patterns [23]. Segments leak only their size and when they changed.

The recursive search route stays only for org shelves that did not opt in.

### 3.7 Office

The secsync pattern [24]: an encrypted Yjs snapshot plus an encrypted update
log under a document key wrapped like a CK. `live.ts` keeps relaying bytes it
never needed to read; every update and cursor is sealed and signed; a client
compacts the log every 500 updates or on close. `title` and `excerpt` move into
sealed metadata. Import and export move from the server into a Worker; phase 5
starts by listing any office package that cannot run in a browser.

### 3.8 Sharing

- **People:** the sharer wraps the folder's FK (or a file's CK) to the
  recipient's Drive public key with the hybrid envelope and signs it; the
  recipient checks the key against the key log. Removing someone rotates the
  key for future writes [15]; re-encrypting the past is decision 5.
- **Links:** `/s/<token>#<key>`. The fragment never reaches the server; the
  page sets `Referrer-Policy: no-referrer` and decrypts in the visitor's
  browser. A password also wraps the link key under Argon2id
  (`password-lock.ts`); expiry and download caps stay server-enforced, since
  they guard the delivery of ciphertext.
- **Drop points:** each request carries a public key whose private half sits
  under the destination folder's FK; the visitor's browser seals to it.

### 3.9 Versions

Built encrypted from the start: each version is a new CK and blob, the version
list is sealed in the file's metadata, and the server enforces retention by
count and age, which it can do from sizes and times alone.

### 3.10 Sync, offline and backends

Offline changes keep queuing in the client; conflicts are detected by version
ids, never by content hashes. Desktop and mobile do the crypto natively, from
one Rust crate compiled to WebAssembly for the web (the Rust-first direction).
Optional Padmé padding hides exact sizes (at most about 12% overhead) [26].

Any backend stores opaque blobs at `.polaris/e2ee/<shard>/<blob id>` - the
Cryptomator model [8]. **On a NAS or SMB share the server reads the device, but
what it reads is ciphertext:** neither the server, the NAS, nor anyone browsing
the share over SMB sees names or contents. The price is that the NAS's own
apps and a person browsing the share directly see only opaque files. Org
shelves that do not opt in stay plain and browsable, as today.

### 3.11 What the server can no longer do, and its replacement

| Server feature                    | Replacement                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Thumbnails, previews              | Made and sealed on the device (3.5)                                                                                            |
| Recursive name search             | Device index and segments (3.6)                                                                                                |
| Office import, export, PDF        | Worker in the client (3.7)                                                                                                     |
| Selection as zip (`download-zip`) | Streaming zip written in the Service Worker                                                                                    |
| Archive password detection        | Reads the first opened chunk on the client                                                                                     |
| VirusTotal or other scanning      | Optional hash lookup from the client when opening a file somebody else shared; dangerous-type warning from the sealed metadata |
| Google-linked office files        | Cannot be zero knowledge (Google reads them); labeled as not end-to-end encrypted, or refused (decision 6)                     |
| Polar and MCP `drive_*` tools     | Run on a device that holds the keys, or a visible per-folder grant to a server-run member, as in chat (decision 6)             |
| Third-party WebDAV/rclone         | Not possible without a Polaris client; the CLI and desktop client do the crypto                                                |
| Disk moves, quota, folder sizes   | Unchanged: blobs are opaque and their sizes are known                                                                          |

### 3.12 Deduplication

None. Convergent encryption would let a server confirm who holds a known file
and learn the rest of a nearly known one [25]; Peergos and the chat format
refuse it for the same reason.

### 3.13 Recovery

The Drive key has its own locks: the same password (a second output of the
OPAQUE export key), the device key, passkey PRF, QR approval, and a **printable
recovery kit** - 24 words plus a QR code encoding 256 random bits that wrap DK,
printed from Settings and checked by typing three of the words back. Because
chat's `AK` is recoverable by an organization quorum, Drive keys are not
wrapped under `AK`, so that quorum never opens a drive (decision 1). Password,
every device and the kit all lost means the drive is lost; the screen says so
before migration starts, as Apple does [20].

## 4. Performance budget

| Path                           | Budget                                                                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Upload and download            | Encryption under 5% of transfer time at 1 Gbit/s; tag overhead 0.024% (16 bytes per 64 KiB); a Worker per transfer, nothing on the main thread |
| Folder listing (1,000 entries) | Names sealed in one manifest page per 1,000 entries: one decrypt, under 5 ms after the bytes arrive                                            |
| Thumbnail                      | 4-24 KiB sealed, under 1 ms to open; no extra round trip                                                                                       |
| First frame, seek              | Same round trips as today; header cached with the listing                                                                                      |
| Search                         | First results from the device index under 50 ms; segments fetched once and cached                                                              |
| Office keystroke to peer       | Seal and relay under 2 ms over today                                                                                                           |
| Phone                          | Thumbnails and indexing only while charging or in the foreground, never blocking an upload                                                     |

Phase 0 measures AES-GCM throughput in WebCrypto and the Rust build on a
low-end Android phone and desktop browsers; any path that misses its budget
blocks the phase that needs it.

## 5. Migration of existing files

- **Per file, resumable, idempotent.** An additive table records each item's
  state (`plain`, `sealed`, `verified`, `purged`). Sealing writes a new blob,
  reopens it against the digest, then swaps the pointer in one transaction; a
  crash leaves the item readable in one of its two forms.
- **Works with the person offline.** The server already holds the plain bytes,
  so it can seal them to the Drive public key without them and forget the
  keys. That reveals nothing new but trusts the erasure; the next write of
  each file gets a client key, and a strict mode re-encrypts from the device
  (decision 2).
- **No data loss.** The plain original stays in a holding area for a window
  (decision 4) before it is purged - the only destructive step, logged, and
  reversible until then by "Turn encryption off" in Settings.
- **Mixed state works:** sealed and plain items list side by side; nothing locks.
- An account with no Drive key yet waits until its next sign-in creates one
  and the kit is printed (decision 3).

## 6. Rollout

Agent wall-clock, behind a pilot flag and kill switch as chat did.

| Phase | Scope                                                                                   | Effort  |
| ----- | --------------------------------------------------------------------------------------- | ------- |
| 0     | Format, key hierarchy, Drive locks, recovery kit, test vectors, throughput measurements | 3 days  |
| 1     | Sealed upload, download, listing and names for new files in a pilot drive               | 5 days  |
| 2     | Client thumbnails, viewers on decrypted streams, Service Worker seeking, zip            | 4 days  |
| 3     | Sharing to people, links with the key in the fragment, drop points, revocation          | 4 days  |
| 4     | Device index and shared segments                                                        | 3 days  |
| 5     | Office: sealed snapshots and updates, client import and export                          | 5 days  |
| 6     | Encrypted versions                                                                      | 2 days  |
| 7     | Migration, holding area, purge                                                          | 4 days  |
| 8     | Org shelf opt-in, NAS and cloud backends, native clients                                | 4 days  |
| 9     | External cryptographic audit before general launch                                      | outside |

About 34 agent days, then the audit.

## 7. Risks

- **Malicious-server attacks** have broken nearly every product in section 1.
  Mitigation: authenticated wraps, signed manifests, key commitment, test
  vectors, an audit.
- **The server serves the JavaScript.** A modified server can ship code that
  exfiltrates keys; the chat mitigations (verified apps mode, key log, notice
  of new devices) apply unchanged.
- **Lost keys are lost files.** The kit is the only defense; there is no help
  desk.
- **Metadata** - sizes, tree shape, times, access patterns - stays visible.
- **Browser eviction** drops the local index; segments rebuild it.
- **Phone CPU and memory:** everything streams; nothing is held whole.

## 8. Open decisions for the owner

1. Chat's organization quorum can recover `AK`. Keep Drive keys off `AK` (a
   separate Drive key, so no quorum opens a drive), and wrap shares to the
   recipient's Drive key so a shared item is not recoverable through the
   recipient's organization either? Recommended: yes to both.
2. Migration: the server seals existing files with the person offline (fast,
   but trusts that it erased the keys), or every file is re-encrypted from the
   person's device (strict, slow, needs a device online)? Recommended: server
   seal, client keys on next write, strict mode available.
3. Must the recovery kit be printed and checked before a drive's migration
   starts? Recommended: yes.
4. How long do plain originals stay in the holding area before purge?
   Recommended: 14 days.
5. On unshare: rotate keys for future writes only, or also re-encrypt
   everything the removed person could read? Recommended: future writes, with
   a "Re-encrypt now" action.
6. Google-linked office files and server-run access (Polar, MCP tools): refused
   in an encrypted drive, or allowed per folder with a visible "not end-to-end
   encrypted" label? Recommended: allowed per folder, labeled.
7. Size padding (Padmé, up to about 12% more storage): on by default?
   Recommended: on.
8. Personal drives on a NAS: accept opaque blobs on the share, or keep personal
   drives on the instance's own storage? Recommended: accept, with the
   consequence stated when the storage is chosen.
9. External cryptographic audit before general launch? Recommended: yes.

## Implementation

Owner decisions taken (2026-11-29): the whole personal Drive; zero loss of
features; on unshare, keys rotate for future writes and a "Re-encrypt now"
action re-encrypts the past (5); Polar and MCP tools read an item only with a
grant approved from another of the owner's own devices, per item and time
limited (6); Google integrations off inside an encrypted Drive (6); recovery
kit saved before migration (3); 14-day holding area (4); Padme on (7); NAS
sources allowed (8).

One change from 3.13: the organization quorum that could rebuild `AK` was
removed (VULN-0056), so `DK` is sealed under `AK` and inherits exactly the
person's own locks (password, device, passkey PRF, QR approval, the recovery
kit). The kit gate checks the chat recovery-code lock for the current `AK`
version.

Since 2026-11-30 (VULN-0058) `DK` has generations that move with `AK`: a
rotation seals `DK` n+1 under the new `AK`, re-seals the root folder key to it
and wraps `DK` n under `DK` n+1 (`DriveE2eeKeyGeneration`; `nextDriveGeneration`
and `previousDriveKeys` in `lib/drive/e2ee/key-client.ts`). Records signed with
an older `DK` verify with that generation's public key. The root folder key is
carried over, not replaced: content written after a rotation is out of reach
of a leaked old `DK` only once the tree layer re-keys the root's children.
After a rotation the kit gate asks for a new kit, since the old one opens only
the old `AK`.

| Milestone                                                                                                                                                                       | State                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crypto core: content format, key commitment, seekable chunks, Padme, key wraps, sealed names and tags, signed records, grant keys (`chat-crypto` `drive-content`, `drive-keys`) | Built, tested                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Key management: `DriveE2eeAccount`, the route `/api/drive/e2ee`, the browser half (`lib/drive/e2ee/key-client.ts`), the kit gate, turn on/off                                   | Built, tested; screen in Drive settings (`drive/settings/drive-encryption.tsx`)                                                                                                                                                                                                                                                                                                                                                                      |
| Migration ledger (`DriveE2eeItem`) and purge rules (14 days, never while reverting)                                                                                             | Ledger and rules built; the sweep that seals and purges is not                                                                                                                                                                                                                                                                                                                                                                                       |
| Agent grants (`DriveE2eeGrant`): request, approve from another session, expiry, key destruction                                                                                 | Built, tested; not wired into Polar or MCP tools yet                                                                                                                                                                                                                                                                                                                                                                                                 |
| Node tree (`DriveE2eeNode`): sealed names, wrapped folder and content keys, name tags, signed folder and version records                                                        | Built, tested (`lib/drive/e2ee/nodes.ts`, `tree-client.ts`)                                                                                                                                                                                                                                                                                                                                                                                          |
| Upload, download, listing, new folder, rename, move, delete for new files                                                                                                       | Built, tested end to end over a fake database and drive. The "Encrypted" location of the Drive explorer (`/drive?c=encrypted:drive`; `/drive/encrypted` redirects there), shown while the account's encryption is on. Uploads go in 4 MiB blocks, three in parallel, each retried on its own and skipped when already in; the commit joins them into one blob                                                                                        |
| Thumbnails, viewers on decrypted streams, Service Worker seeking, zip                                                                                                           | Built, tested over the fake database and drive: picture thumbnails made and sealed on the uploading device (`lib/drive/e2ee/thumbnails.ts`, column `DriveE2eeNode.thumbnail`); audio and video play and seek through the service worker (`stream-client.ts`, `public/sw.js`); a folder downloads as a zip built in the tab (`zip-client.ts`). Other files still open whole, verified, in the viewer. Not exercised in a real browser on this machine |
| Sharing to people and by link, unshare rotation, "Re-encrypt now"                                                                                                               | Not started                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Search index and segments, Office, versions                                                                                                                                     | Not started                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Settings screen (switch, kit check, grant approvals)                                                                                                                            | Switch and kit check built; grant approvals not                                                                                                                                                                                                                                                                                                                                                                                                      |

### Deviations from the design, and why

- **The encrypted location is its own panel inside the explorer**, not the
  explorer's shared file list. That list keeps listings in `localStorage` for
  an instant repaint and asks the server for thumbnails, search, activity and
  archive contents by path; each of those would write a clear name to disk or
  send a path the server cannot answer. The panel keeps clear names in this
  tab's memory only.
- **Moving a file needs the manifest hash its version record signs.** It is
  kept in the file's sealed metadata (`manifest`, base64url) from now on; a
  file sealed before that has its blob hashed once, without decrypting, when
  it is moved. The old record is verified before the new one is signed, so a
  key the server swapped is refused rather than signed over.
- **Resuming an upload works within the tab** (per-block retries, waiting
  for the connection to come back), not across a reload: resuming after a
  reload would mean writing the content key to storage. Blocks of an upload
  that was never committed are removed when the next one starts, after seven
  days (`PARTS_KEPT_MS`).
- **The open folder is in the address by id** (`p=<id>/<id>`), never by
  name; a reload opens the chain again, checking each folder sits under the
  one before it and opens under its key.

- **The service worker carries bytes, not keys.** 3.4 has the worker open
  the chunks; here it asks the tab that opened the file for each range, and
  that tab fetches and opens only the sealed chunks the range needs. The
  content key never reaches the worker, so a worker that outlives the tab
  holds nothing. Before a stream opens, the version record is verified with
  the manifest kept in the sealed metadata; a file sealed before that opens
  whole instead.
- **Thumbnails reuse the content format under `TK`** (key commitment, STREAM
  chunks, Padme) with a 4-byte length prefix as framing, rather than a new
  sealing scheme. They are kept in a nullable column beside the node, fetched
  a screen at a time, not in the listing itself, so a page of 1,000 entries
  stays small. Pictures only for now (PNG, JPEG, WebP, GIF, AVIF, BMP; vector
  images are left out); PDF first pages and video frames, and thumbnails made
  by the next device that lists a folder, are not built.
- **The zip is built in the tab's memory**, not streamed from the worker, and
  is bounded to 2 GB and 10,000 items with a message that says so; each file
  in it is verified exactly as a single download is, and one that does not
  verify stops the zip.

## References

1. SpiderOak, Encryption white paper. https://spideroak.com/resources/encryption-white-paper
2. SpiderOak support, Send files to others (ShareRooms). https://support.spideroak.com/hc/en-us/articles/115001854103-Send-Files-to-Others
3. Proton, The Proton Drive security model. https://proton.me/blog/protondrive-security
4. Proton Drive on the App Store (name search on the web). https://apps.apple.com/us/app/proton-drive-photo-backup/id1509667851
5. Proton, Engineering message content search. https://proton.me/blog/engineering-message-content-search
6. GrapheneOS forum, Proton Drive extremely slow at loading thumbnails. https://discuss.grapheneos.org/d/23771-proton-drive-extremely-slow-at-loading-thumbnails-previewing-photos
7. Backendal, Haller, Paterson, MEGA: Malleable Encryption Goes Awry, IEEE S&P 2023. https://eprint.iacr.org/2022/959
8. Cryptomator, Vault cryptography. https://docs.cryptomator.org/security/vault/
9. Filen, API cryptography guide. https://docs.filen.io/docs/api/guides/cryptography
10. Filen, Whitepaper. https://filen.io/hub/resources/filen-whitepaper-secure-cloud-storage-redefined/
11. Securitum, Internxt web and mobile reports. https://www.securitum.com/public-reports/internxt-web.pdf, https://securitum.com/public-reports/internxt-mobile.pdf
12. Hofmann, Truong, End-to-End Encrypted Cloud Storage in the Wild: A Broken Ecosystem, CCS 2024. https://eprint.iacr.org/2024/1616
13. Cryptographic analysis of Nextcloud's end-to-end encryption, IEEE Euro S&P 2024. https://eprint.iacr.org/2024/546
14. Nextcloud, Using end-to-end encryption. https://docs.nextcloud.com/server/stable/user_manual/en/files/using_e2ee.html; RFC: https://github.com/nextcloud/end_to_end_encryption_rfc/blob/master/RFC.md
15. Keybase, Crypto spec: the Keybase filesystem. https://book.keybase.io/docs/crypto/kbfs
16. Peergos book, CHAMP and cryptree. https://book.peergos.org/architecture/champ.html
17. Peergos, FOSDEM 2026 slides. https://www.fosdem.org/2026/events/attachments/WXN9KF-peergos-e2ee-web/slides/251971/peergos_wwdyjli.pdf
18. Skiff whitepaper 2022. https://skiff-org.github.io/whitepaper/Skiff_Whitepaper_2022.pdf
19. Ente, Machine learning. https://ente.com/ml/; help: https://ente.com/help/photos/features/search-and-discovery/machine-learning
20. Apple Platform Security, Advanced Data Protection for iCloud. https://support.apple.com/guide/security/sec973254c5f; https://support.apple.com/102651
21. C2SP, age-encryption.org/v1. https://github.com/C2SP/C2SP/blob/main/age.md
22. Tink, AES-GCM-HKDF Streaming AEAD. https://developers.google.com/tink/streaming-aead/aes_gcm_hkdf_streaming
23. Cash, Grubbs, Perry, Ristenpart, Leakage-Abuse Attacks Against Searchable Encryption, CCS 2015. https://doi.org/10.1145/2810103.2813700
24. secsync, end-to-end encrypted CRDT relay. https://github.com/nikgraf/secsync
25. Tahoe-LAFS, Drew Perttula and the learn-the-remaining-information attack. https://tahoe-lafs.org/hacktahoelafs/drew_perttula.html
26. Nikitin et al., Reducing Metadata Leakage from Encrypted Files and Communication with PURBs (Padmé), PETS 2019. https://petsymposium.org/popets/2019/popets-2019-0056.php
