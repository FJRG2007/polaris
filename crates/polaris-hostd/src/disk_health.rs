//! Whether the disks in this host are failing, read from the host itself.
//!
//! Three kinds of evidence, none of which needs a package on the host:
//!
//! - the NVMe health log, asked of the controller with the admin "get log page"
//!   command (`/dev/nvme<N>`, reachable because the daemon is privileged);
//! - the kernel's own words about a disk - medium errors, failed I/O, a
//!   filesystem remounted read-only - from `/dev/kmsg`, which keeps them even
//!   after the disk stopped answering;
//! - what each ext4 filesystem says about itself in `/sys/fs/ext4/<dev>/`.
//!
//! `smartctl` is an extra source for SATA and SAS disks, which have no health
//! log a plain read can reach: used when it is installed, never required.
//!
//! This only reports what was read. Deciding what it means - and telling a
//! person - is the dashboard's (`lib/disk-health`), so a threshold changes
//! with an update of one side rather than both.

use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};

use serde::Serialize;

/// Most kernel lines a reading keeps: the last of what matched.
pub const MAX_KERNEL_LINES: usize = 20;
/// Longest a kernel line is kept, so one runaway message cannot fill a response.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const MAX_LINE: usize = 300;
/// Longest `smartctl` text kept per disk.
const MAX_SMARTCTL: usize = 12 * 1024;

/// The NVMe SMART / health information log page (`0x02`), as the spec lays it out.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NvmeSmart {
    /// Bit 0 spare below threshold, 1 temperature, 2 reliability degraded,
    /// 3 media read-only, 4 volatile memory backup failed, 5 persistent memory.
    pub critical_warning: u8,
    pub temperature_c: Option<i32>,
    pub available_spare: u8,
    pub available_spare_threshold: u8,
    /// May exceed 100: the drive keeps counting past its rated endurance.
    pub percentage_used: u8,
    pub power_on_hours: u64,
    pub unsafe_shutdowns: u64,
    pub media_errors: u64,
}

fn le(bytes: &[u8]) -> u64 {
    // The log keeps 128-bit counters; a drive past 2^64 of any of them is not a
    // number worth keeping exact, so the high half saturates.
    let (low, high) = bytes.split_at(8);
    if high.iter().any(|b| *b != 0) {
        return u64::MAX;
    }
    u64::from_le_bytes(low.try_into().unwrap_or([0; 8]))
}

/// Read the 512-byte health log. `None` when it is not one.
pub fn parse_nvme_smart(page: &[u8]) -> Option<NvmeSmart> {
    if page.len() < 192 {
        return None;
    }
    let kelvin = u16::from_le_bytes([page[1], page[2]]);
    Some(NvmeSmart {
        critical_warning: page[0],
        // 0 means "not reported"; the field is a Kelvin value otherwise.
        temperature_c: (kelvin > 0).then(|| i32::from(kelvin) - 273),
        available_spare: page[3],
        available_spare_threshold: page[4],
        percentage_used: page[5],
        power_on_hours: le(&page[128..144]),
        unsafe_shutdowns: le(&page[144..160]),
        media_errors: le(&page[160..176]),
    })
}

/// Whether a kernel log line is the kernel complaining about a disk or the
/// filesystem on it.
pub fn is_disk_trouble(line: &str) -> bool {
    let line = line.to_ascii_lowercase();
    const SIGNS: &[&str] = &[
        "critical medium error",
        "medium error",
        "unrecovered read error",
        "buffer i/o error",
        "blk_update_request: i/o error",
        "i/o error, dev ",
        "remounting filesystem read-only",
        "ext4-fs error",
        "xfs_do_force_shutdown",
        "xfs: log i/o error",
        "btrfs: error",
        "failed command: read",
        "failed command: write",
        "exception emask",
        "hard resetting link",
    ];
    // A line that only names the NVMe driver is usually the disk being found at
    // boot; only its complaints count.
    const NVME_COMPLAINTS: &[&str] = &[
        "i/o error",
        "timeout",
        "controller is down",
        "resetting controller",
        "controller reset",
        "abort",
    ];
    if names_a_device_without_data(&line) {
        return false;
    }
    if line.contains("nvme") && NVME_COMPLAINTS.iter().any(|word| line.contains(word)) {
        return true;
    }
    SIGNS.iter().any(|sign| line.contains(sign))
}

/// Devices that never hold data a reading is about: loop images (snaps),
/// optical drives, RAM disks, network blocks, floppies. `list_disks` skips them
/// too; their errors (an empty drive tray, a snap mount) are routine.
const NOT_A_DISK: &[&str] = &["loop", "sr", "ram", "zram", "nbd", "fd"];

/// Whether a lowercased kernel line is about one of `NOT_A_DISK`, named as
/// `dev <name>` or `device <name>`.
fn names_a_device_without_data(line: &str) -> bool {
    ["dev ", "device "].iter().any(|marker| {
        line.match_indices(marker).any(|(at, _)| {
            let before = line[..at].chars().next_back();
            if before.is_some_and(|c| c.is_ascii_alphanumeric()) {
                return false;
            }
            let name = &line[at + marker.len()..];
            NOT_A_DISK.iter().any(|prefix| {
                name.strip_prefix(prefix)
                    .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()))
            })
        })
    })
}

/// The record's message of one `/dev/kmsg` line:
/// `6,339,5140900,-;message` (the part after the first `;`).
pub fn kmsg_message(record: &str) -> &str {
    record
        .split_once(';')
        .map_or(record, |(_, message)| message)
        .lines()
        .next()
        .unwrap_or("")
        .trim()
}

/// A disk the kernel knows, with whatever could be asked of it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    pub device: String,
    /// `nvme`, or `other` for everything with a SCSI/ATA face.
    pub kind: &'static str,
    pub model: Option<String>,
    pub size_bytes: Option<u64>,
    pub rotational: Option<bool>,
    pub smart: Option<NvmeSmart>,
    /// `smartctl -H -A -i` output where smartctl exists and answered.
    pub smartctl: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesystemErrors {
    pub device: String,
    pub errors: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub disks: Vec<Disk>,
    pub kernel: Vec<String>,
    pub filesystems: Vec<FilesystemErrors>,
}

fn read_trim(path: &Path) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

/// Whole disks under a `/sys/block`-shaped directory: not partitions, and not
/// the virtual devices (loop, ram, device-mapper, zram) that have no hardware.
pub fn list_disks(block_dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(block_dir)
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
                .filter(|name| {
                    !["loop", "ram", "dm-", "zram", "md", "sr", "nbd", "fd"]
                        .iter()
                        .any(|prefix| name.starts_with(prefix))
                })
                // A stick or a card reader comes and goes; it holds no data a server runs on.
                .filter(|name| {
                    read_trim(&block_dir.join(name).join("removable")).as_deref() != Some("1")
                })
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

/// `nvme0n1` -> `nvme0`: the controller whose character device takes admin commands.
pub fn nvme_controller(namespace: &str) -> Option<String> {
    let rest = namespace.strip_prefix("nvme")?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    (!digits.is_empty()).then(|| format!("nvme{digits}"))
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use std::fs::OpenOptions;
    use std::io::Read;
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::OpenOptionsExt;

    /// `struct nvme_admin_cmd`, 72 bytes, as `<linux/nvme_ioctl.h>` lays it out.
    #[repr(C)]
    #[derive(Default)]
    struct AdminCmd {
        opcode: u8,
        flags: u8,
        rsvd1: u16,
        nsid: u32,
        cdw2: u32,
        cdw3: u32,
        metadata: u64,
        addr: u64,
        metadata_len: u32,
        data_len: u32,
        cdw10: u32,
        cdw11: u32,
        cdw12: u32,
        cdw13: u32,
        cdw14: u32,
        cdw15: u32,
        timeout_ms: u32,
        result: u32,
    }

    /// `_IOWR('N', 0x41, struct nvme_admin_cmd)`.
    const NVME_IOCTL_ADMIN_CMD: u64 = 0xC048_4E41;

    extern "C" {
        fn ioctl(fd: i32, request: u64, ...) -> i32;
    }

    /// Ask a controller for its health log: opcode `0x02` (get log page), log
    /// id `0x02`, the whole 512 bytes, for every namespace (`nsid` 0xFFFFFFFF).
    pub fn nvme_health(controller: &str) -> Option<NvmeSmart> {
        let device = OpenOptions::new()
            .read(true)
            .custom_flags(0x800) // O_NONBLOCK: never wait on a controller that has stopped answering
            .open(Path::new("/dev").join(controller))
            .ok()?;
        let mut page = [0u8; 512];
        let mut command = AdminCmd {
            opcode: 0x02,
            nsid: 0xFFFF_FFFF,
            addr: page.as_mut_ptr() as u64,
            data_len: page.len() as u32,
            // cdw10: log id in bits 7:0, number of dwords minus one in bits 27:16.
            cdw10: 0x02 | (((page.len() as u32 / 4) - 1) << 16),
            timeout_ms: 5_000,
            ..AdminCmd::default()
        };
        // SAFETY: `command` is a correctly laid out `nvme_admin_cmd` and `page`
        // outlives the call; the kernel writes at most `data_len` bytes into it.
        let status = unsafe {
            ioctl(
                device.as_raw_fd(),
                NVME_IOCTL_ADMIN_CMD,
                &mut command as *mut AdminCmd,
            )
        };
        (status == 0).then(|| parse_nvme_smart(&page)).flatten()
    }

    /// The kernel's recent lines about disks, oldest first. `/dev/kmsg` returns
    /// one record per read; opened non-blocking it ends with EAGAIN instead of
    /// waiting for a new line.
    pub fn kernel_trouble() -> Vec<String> {
        let Ok(mut kmsg) = OpenOptions::new()
            .read(true)
            .custom_flags(0x800)
            .open("/dev/kmsg")
        else {
            return Vec::new();
        };
        let mut found: Vec<String> = Vec::new();
        let mut record = vec![0u8; 8192];
        // A record is at least a few bytes, so this bounds a ring buffer that
        // holds thousands of lines without trusting EAGAIN to arrive.
        for _ in 0..100_000 {
            match kmsg.read(&mut record) {
                Ok(0) | Err(_) => break,
                Ok(len) => {
                    let text = String::from_utf8_lossy(&record[..len]);
                    let message = kmsg_message(&text);
                    if is_disk_trouble(message) {
                        found.push(message.chars().take(MAX_LINE).collect());
                    }
                }
            }
        }
        let skip = found.len().saturating_sub(MAX_KERNEL_LINES);
        found.split_off(skip)
    }
}

/// `smartctl -H -A -i` for one disk, when the tool exists. Arguments are fixed
/// and the device is a name read from `/sys/block`, never from a request.
fn smartctl(device: &str) -> Option<String> {
    let output = Command::new("smartctl")
        .args(["-H", "-A", "-i", &format!("/dev/{device}")])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    // Its exit status is a bit field that flags a failing disk, so only "did
    // not run" (no output) is a non-answer.
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    (!text.trim().is_empty()).then(|| text.chars().take(MAX_SMARTCTL).collect())
}

/// ext4 filesystems and the errors each has recorded, from `/sys/fs/ext4`.
pub fn filesystem_errors(ext4_dir: &Path) -> Vec<FilesystemErrors> {
    let mut found: Vec<FilesystemErrors> = fs::read_dir(ext4_dir)
        .map(|entries| {
            entries
                .filter_map(|entry| {
                    let entry = entry.ok()?;
                    let device = entry.file_name().into_string().ok()?;
                    let errors = read_trim(&entry.path().join("errors_count"))?
                        .parse()
                        .ok()?;
                    Some(FilesystemErrors { device, errors })
                })
                .collect()
        })
        .unwrap_or_default();
    found.sort_by(|a, b| a.device.cmp(&b.device));
    found
}

/// Read every disk in this host. Never fails: what could not be read is absent.
pub fn read() -> Report {
    let block = Path::new("/sys/block");
    let mut disks = Vec::new();
    for name in list_disks(block) {
        let dir = block.join(&name);
        let is_nvme = name.starts_with("nvme");
        #[cfg(target_os = "linux")]
        let smart = nvme_controller(&name).and_then(|c| linux::nvme_health(&c));
        #[cfg(not(target_os = "linux"))]
        let smart = None;
        disks.push(Disk {
            kind: if is_nvme { "nvme" } else { "other" },
            model: read_trim(&dir.join("device/model")),
            size_bytes: read_trim(&dir.join("size"))
                .and_then(|sectors| sectors.parse::<u64>().ok())
                .map(|sectors| sectors.saturating_mul(512)),
            rotational: read_trim(&dir.join("queue/rotational")).map(|flag| flag == "1"),
            smartctl: if smart.is_none() {
                smartctl(&name)
            } else {
                None
            },
            smart,
            device: name,
        });
    }
    #[cfg(target_os = "linux")]
    let kernel = linux::kernel_trouble();
    #[cfg(not(target_os = "linux"))]
    let kernel = Vec::new();
    Report {
        disks,
        kernel,
        filesystems: filesystem_errors(Path::new("/sys/fs/ext4")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(f: impl FnOnce(&mut [u8; 512])) -> [u8; 512] {
        let mut bytes = [0u8; 512];
        f(&mut bytes);
        bytes
    }

    #[test]
    fn reads_the_health_log_fields_where_the_spec_puts_them() {
        let log = page(|b| {
            b[0] = 0x04;
            b[1..3].copy_from_slice(&(273u16 + 41).to_le_bytes());
            b[3] = 97;
            b[4] = 10;
            b[5] = 3;
            b[128..136].copy_from_slice(&5_000u64.to_le_bytes());
            b[144..152].copy_from_slice(&12u64.to_le_bytes());
            b[160..168].copy_from_slice(&7u64.to_le_bytes());
        });
        let smart = parse_nvme_smart(&log).expect("a full page parses");
        assert_eq!(smart.critical_warning, 4);
        assert_eq!(smart.temperature_c, Some(41));
        assert_eq!(smart.available_spare, 97);
        assert_eq!(smart.available_spare_threshold, 10);
        assert_eq!(smart.percentage_used, 3);
        assert_eq!(smart.power_on_hours, 5_000);
        assert_eq!(smart.unsafe_shutdowns, 12);
        assert_eq!(smart.media_errors, 7);
    }

    #[test]
    fn a_short_page_is_not_a_health_log() {
        assert_eq!(parse_nvme_smart(&[0u8; 100]), None);
    }

    #[test]
    fn a_counter_past_64_bits_saturates_instead_of_wrapping() {
        let log = page(|b| b[175] = 1);
        assert_eq!(
            parse_nvme_smart(&log).map(|s| s.media_errors),
            Some(u64::MAX)
        );
    }

    #[test]
    fn an_unreported_temperature_is_none() {
        assert_eq!(
            parse_nvme_smart(&[0u8; 512]).and_then(|s| s.temperature_c),
            None
        );
    }

    #[test]
    fn recognizes_the_kernel_lines_of_a_dying_nvme() {
        for line in [
            "nvme0n1: I/O Cmd(0x2) @ LBA 12345, 8 blocks, I/O Error (sct 0x2 / sc 0x81) MORE DNR",
            "critical medium error, dev nvme0n1, sector 12345 op 0x0:(READ) flags 0x80700 phys_seg 1 prio class 2",
            "Buffer I/O error on dev dm-0, logical block 1, async page read",
            "blk_update_request: I/O error, dev sda, sector 8 op 0x0:(READ)",
            "EXT4-fs error (device dm-0): ext4_find_entry:1455: inode #2: comm ls: reading directory lblock 0",
            "EXT4-fs (dm-0): Remounting filesystem read-only",
            "nvme nvme0: I/O 12 QID 3 timeout, aborting",
            "ata1.00: failed command: READ FPDMA QUEUED",
        ] {
            assert!(is_disk_trouble(line), "{line}");
        }
    }

    #[test]
    fn ordinary_kernel_lines_are_not_trouble() {
        for line in [
            "nvme nvme0: pci function 0000:01:00.0",
            "nvme nvme0: 8/0/0 default/read/poll queues",
            "EXT4-fs (dm-0): mounted filesystem with ordered data mode. Quota mode: none.",
            "usb 1-1: new high-speed USB device number 2 using xhci_hcd",
            "I/O error, dev loop0, sector 0 op 0x0:(READ) flags 0x80700 phys_seg 1 prio class 2",
            "Buffer I/O error on dev sr0, logical block 0, async page read",
        ] {
            assert!(!is_disk_trouble(line), "{line}");
        }
    }

    #[test]
    fn takes_the_message_out_of_a_kmsg_record() {
        assert_eq!(
            kmsg_message("6,339,5140900,-;EXT4-fs error\n SUBSYSTEM=block"),
            "EXT4-fs error"
        );
        assert_eq!(kmsg_message("no separator"), "no separator");
    }

    #[test]
    fn finds_the_controller_of_a_namespace() {
        assert_eq!(nvme_controller("nvme0n1").as_deref(), Some("nvme0"));
        assert_eq!(nvme_controller("nvme12n3").as_deref(), Some("nvme12"));
        assert_eq!(nvme_controller("sda"), None);
        assert_eq!(nvme_controller("nvme"), None);
    }
}
