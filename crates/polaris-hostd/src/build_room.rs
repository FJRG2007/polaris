//! The room a build gets on this machine, so building never starves what runs here.
//!
//! The engine's builder ignores `--memory` and `--cpu-quota`, but it does run its
//! steps under the control group it is told to. One group is kept for every build:
//! it gives way to the services whenever both want the processor or the disk, and
//! it can never take the last of the memory. A service with limits of its own gets
//! a group inside that one.
//!
//! The script runs just before a build, in a container that sees the machine's
//! groups and nothing else of it. The same one is in the dashboard's
//! `deploy/build-room.ts`, for servers reached over SSH.

use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::host_security::{wait_all, TOOLS_IMAGE};

/// Prints `POLARIS_BUILD=<group>`, or nothing when a limit could not be set.
pub const ROOM_SCRIPT: &str = r#"c=/cg; s=polaris-build.slice; n=$1; q=$2; m=$3; ok=1; put() { echo "$1" > "$2"; }; all=$(awk '/^MemTotal:/{printf "%.0f", $2*870}' /proc/meminfo); if [ -f $c/cgroup.controllers ]; then p=$c/$s; d=$p/$n; mkdir -p $d || exit 0; for k in cpu memory io; do put +$k $c/cgroup.subtree_control; put +$k $p/cgroup.subtree_control; done; put 20 $p/cpu.weight; put 'default 20' $p/io.weight; put $all $p/memory.max; if [ $q -gt 0 ]; then put "$((q*1000)) 100000" $d/cpu.max || ok=0; else put 'max 100000' $d/cpu.max; fi; if [ $m -gt 0 ]; then put $((m*1048576)) $d/memory.max || ok=0; put 0 $d/memory.swap.max; else put max $d/memory.max; put max $d/memory.swap.max; fi; elif [ -d $c/memory ] && [ -d $c/cpu ]; then mkdir -p $c/memory/$s/$n $c/cpu/$s/$n || exit 0; put 205 $c/cpu/$s/cpu.shares; put $all $c/memory/$s/memory.limit_in_bytes; d=$c/cpu/$s/$n; if [ $q -gt 0 ]; then put 100000 $d/cpu.cfs_period_us; put $((q*1000)) $d/cpu.cfs_quota_us || ok=0; else put -1 $d/cpu.cfs_quota_us; fi; d=$c/memory/$s/$n; if [ $m -gt 0 ]; then put $((m*1048576)) $d/memory.limit_in_bytes || ok=0; else put -1 $d/memory.limit_in_bytes; fi; else exit 0; fi; [ $ok = 1 ] && echo "POLARIS_BUILD=$s/$n"; exit 0"#;

/// The group of builds with no limits of their own.
const SHARED_ROOM: &str = "any";

/// Said in the build's output when its limits could not be put on.
pub const NO_ROOM: &str =
    "This server could not limit the build's CPU and memory: it runs without limits.\n";

/// How long making the group may take, the first fetch of its image included.
const ROOM_DEADLINE: Duration = Duration::from_secs(90);

/// The most a service's builds may take: the group they share, hundredths of a
/// core and megabytes, 0 for no limit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuildLimits {
    pub group: String,
    pub cpu: u32,
    pub memory_mb: u32,
}

/// The limits from their header, `<group>:<hundredths of a core>:<megabytes>`.
/// An empty or absent header is no limit.
pub fn parse(header: &str) -> Result<Option<BuildLimits>, String> {
    if header.is_empty() {
        return Ok(None);
    }
    let invalid = || "invalid X-Polaris-Build-Limits".to_string();
    let mut words = header.split(':');
    let (Some(group), Some(cpu), Some(memory), None) =
        (words.next(), words.next(), words.next(), words.next())
    else {
        return Err(invalid());
    };
    let named = (1..=63).contains(&group.len())
        && !group.starts_with('-')
        && group
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    let number = |word: &str, least: u32, most: u32| {
        if word.is_empty() || !word.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        word.parse::<u32>()
            .ok()
            .filter(|n| *n == 0 || (least..=most).contains(n))
    };
    match (named, number(cpu, 5, 25_600), number(memory, 16, 4_194_304)) {
        (true, Some(cpu), Some(memory_mb)) => Ok(Some(BuildLimits {
            group: group.to_string(),
            cpu,
            memory_mb,
        })),
        _ => Err(invalid()),
    }
}

/// The arguments after `docker` that make the group.
pub fn room_argv(limits: Option<&BuildLimits>) -> Vec<String> {
    let (group, cpu, memory) = limits.map_or((SHARED_ROOM, 0, 0), |l| {
        (l.group.as_str(), l.cpu, l.memory_mb)
    });
    [
        "run",
        "--rm",
        "--privileged",
        "--network",
        "none",
        "-v",
        "/sys/fs/cgroup:/cg",
        TOOLS_IMAGE,
        "/bin/sh",
        "-c",
        ROOM_SCRIPT,
        "polaris",
        group,
        &cpu.to_string(),
        &memory.to_string(),
    ]
    .iter()
    .map(|word| word.to_string())
    .collect()
}

/// The group the script said it made.
fn room_from(output: &str) -> Option<String> {
    output
        .lines()
        .find_map(|line| line.trim().strip_prefix("POLARIS_BUILD="))
        .filter(|group| !group.is_empty())
        .map(str::to_string)
}

/// Whether `docker build` is the current builder, which takes a parent group and
/// ignores limits; the old one is the other way round.
fn current_builder() -> bool {
    Command::new("docker")
        .args(["buildx", "version"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// What a build is told so it stays in its room.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Room {
    /// The group its steps run under.
    pub group: Option<String>,
    /// The arguments after `docker build`.
    pub args: Vec<String>,
    /// Limits were asked for and could not be put on.
    pub missing: bool,
}

/// Make the room for a build. Never an error: a build is not refused because its
/// limits could not be set.
pub fn prepare(limits: Option<&BuildLimits>) -> Room {
    if !current_builder() {
        return Room {
            args: limits.map(old_builder_args).unwrap_or_default(),
            ..Room::default()
        };
    }
    match make(limits) {
        Some(group) => Room {
            args: vec!["--cgroup-parent".into(), group.clone()],
            group: Some(group),
            missing: false,
        },
        None => Room {
            missing: limits.is_some(),
            ..Room::default()
        },
    }
}

fn make(limits: Option<&BuildLimits>) -> Option<String> {
    let mut child = Command::new("docker")
        .args(room_argv(limits))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    // One short line: it fits in the pipe, so reading after the end cannot block.
    let stdout = child.stdout.take()?;
    wait_all(&mut [&mut child], Instant::now() + ROOM_DEADLINE).ok()??;
    let mut output = String::new();
    stdout.take(4096).read_to_string(&mut output).ok()?;
    room_from(&output)
}

fn old_builder_args(limits: &BuildLimits) -> Vec<String> {
    let mut args = Vec::new();
    if limits.memory_mb > 0 {
        let memory = format!("{}m", limits.memory_mb);
        args.extend([
            "--memory".to_string(),
            memory.clone(),
            "--memory-swap".to_string(),
            memory,
        ]);
    }
    if limits.cpu > 0 {
        args.extend([
            "--cpu-period".to_string(),
            "100000".to_string(),
            "--cpu-quota".to_string(),
            (limits.cpu * 1000).to_string(),
        ]);
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_are_one_group_and_two_numbers() {
        assert_eq!(parse("").unwrap(), None);
        assert_eq!(
            parse("3f2a-app:150:2048").unwrap(),
            Some(BuildLimits {
                group: "3f2a-app".into(),
                cpu: 150,
                memory_mb: 2048,
            })
        );
        assert!(parse("a:0:512").is_ok());
        for bad in [
            "a",
            "a:1",
            "a:100:512:x",
            ":100:512",
            "-a:100:512",
            "../a:100:512",
            "A:100:512",
            "a b:100:512",
            "a:-1:512",
            "a:+5:512",
            "a:4:512",
            "a:100:8",
            "a:25601:512",
            "a:100:99999999999",
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_build_without_limits_still_gives_way_to_the_services() {
        let argv = room_argv(None);
        assert_eq!(&argv[argv.len() - 4..], ["polaris", "any", "0", "0"]);
        let limits = parse("app:150:2048").unwrap();
        let argv = room_argv(limits.as_ref());
        assert_eq!(&argv[argv.len() - 4..], ["polaris", "app", "150", "2048"]);
        assert!(!ROOM_SCRIPT.bytes().any(|b| b < 0x20 || b == 0x7f));
    }

    #[test]
    fn the_group_is_read_from_what_the_script_said() {
        assert_eq!(
            room_from("POLARIS_BUILD=polaris-build.slice/app\n").as_deref(),
            Some("polaris-build.slice/app")
        );
        assert_eq!(room_from(""), None);
        assert_eq!(room_from("POLARIS_BUILD=\n"), None);
    }

    #[test]
    fn the_old_builder_takes_the_limits_as_flags() {
        let limits = parse("app:50:256").unwrap().unwrap();
        assert_eq!(
            old_builder_args(&limits),
            [
                "--memory",
                "256m",
                "--memory-swap",
                "256m",
                "--cpu-period",
                "100000",
                "--cpu-quota",
                "50000"
            ]
        );
        let none = parse("app:0:0").unwrap().unwrap();
        assert!(old_builder_args(&none).is_empty());
    }
}
