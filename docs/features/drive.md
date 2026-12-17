# Drive

[Leer en español](drive.es.md) - [Back to the README](../../README.md)

One explorer for your own drive and every storage you connect: local disks,
SFTP, S3-compatible buckets, SMB and NFS shares, UniFi UNAS, Google Drive,
OneDrive and Dropbox. Every account gets a private drive, and every
organization a shelf its members reach.

Every picture is the real interface drawn with made-up people and data, and
follows your light or dark setting. Phone-sized versions are in
[docs/assets/media](../assets/media).

## Every storage in one place

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/drive-light-en-desktop.webp">
  <img src="../assets/media/drive-dark-en-desktop.webp" alt="The drive's root with folders, files and the storage beside it">
</picture>

Uploads and downloads stream, so a multi-gigabyte file never buffers. Images
and documents show their own picture instead of a generic icon, and documents,
spreadsheets, PDFs and media open in a viewer. Folders take favorites, a lock,
and access rules per person, group or role. "Where the room went" walks a
location and shows what takes the space.

## Links you handed out

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/drive-links-light-en-desktop.webp">
  <img src="../assets/media/drive-links-dark-en-desktop.webp" alt="Shared links with their state, downloads and limits">
</picture>

A file or folder goes out as a public link with a password, an expiry, a
download limit, an address range, and what a visitor may do - preview,
download, upload, rename. Each link keeps a log of who opened it and from
where, and can be revoked at once.

## Sharing with people

- **Share** a file or folder with a person, a group or an organization, with a
  role, a note and an expiry. **Invite by email** shares the same way with an
  address that may have no account yet - nothing is sent automatically, so the
  invitation link is copied and handed over by hand. Nothing accepts it for
  them - not a sign-in, not confirming the address: it works when they open the
  link signed in with that address confirmed, and they also see their open
  invitations at the top of Shared. The sender never learns whether the address
  has an account until it is accepted. Accepting never takes away access they
  already hold, and no action outlives the end date of the share that gave it.
- **Send** a file or folder to a person or an organization: a copy by default,
  kept with the sender until it is accepted.
- **Drop points** collect files, or text, from people who have no account.
- **Snippets** hand out text by link, with the same limits as a shared file.

## How far sharing can go

An organization sets how far what it owns may be shared beyond itself: only to
its own members, to guests already in it, to anyone who signs in, or left open
to anyone, including a link that asks for no account. Tightening it stops what
it no longer allows at once - kept on the list as blocked rather than removed -
and loosening it brings those shares back. Set from the organization's own
settings.

## Storage limits

An administrator sets how much Drive space each person gets, the largest file
one upload may carry, and the cap on a Quick send transfer - instance-wide,
with an override for any user, group, role or organization. A person's own
override wins over their group's, their group's over their role's, and their
role's over their organization's; where several overrides reach them at the
same level, the most generous one applies, and Unlimited is as explicit a
choice as any number. A person's own Drive settings show their usage against
their storage, and an upload that will not fit is refused before it starts, or
partway through a transfer.
