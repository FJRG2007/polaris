//! Files a service is given at a path of its own: a configuration file, a
//! certificate, a key.
//!
//! They are written under the mount root, the one folder this daemon and the
//! host see at the same path, and mounted read-only. Each is named by a digest
//! of what it holds, so a changed file is a changed mount and compose replaces
//! the container. The folder is root's alone, so nobody else on the host can
//! read them; the files themselves are readable by any user inside the
//! container, whichever one its image runs as.

use serde::Deserialize;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

/// The folder under the mount root that holds them, one folder per project.
const ROOT: &str = ".service-files";

/// The dashboard's own ceilings (`service-files-schema.ts`).
const MAX_FILES: usize = 50;
const MAX_BYTES: usize = 256 * 1024;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FileSpec {
    /// Digest of the path and the content: 32 hexadecimal characters.
    pub id: String,
    /// Where the container finds it.
    pub path: String,
    pub content: String,
}

fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// An absolute path to a file, of characters neither compose nor a shell reads
/// anything into, outside the folders the kernel answers for.
pub fn valid_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix('/') else {
        return false;
    };
    path.len() <= 255
        && rest.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._@+-".contains(&b))
        })
        && !["proc", "sys", "dev"].contains(&rest.split('/').next().unwrap_or(""))
}

pub fn validate(files: &[FileSpec]) -> Result<(), String> {
    if files.len() > MAX_FILES {
        return Err("too many files".into());
    }
    for (index, file) in files.iter().enumerate() {
        if !valid_id(&file.id) {
            return Err("invalid file id".into());
        }
        if !valid_path(&file.path) {
            return Err(format!("invalid file path: {:?}", file.path));
        }
        if file.content.len() > MAX_BYTES {
            return Err(format!("{} is too large", file.path));
        }
        if files[..index].iter().any(|other| other.path == file.path) {
            return Err(format!("{} is there twice", file.path));
        }
    }
    Ok(())
}

/// Whether a source under the mount root reaches into this folder.
pub fn is_reserved(source: &str) -> bool {
    Path::new(source)
        .components()
        .find_map(|part| match part {
            Component::Normal(name) => Some(name == ROOT),
            _ => None,
        })
        .unwrap_or(false)
}

pub fn dir(mount_root: &Path, project: &str) -> PathBuf {
    mount_root.join(ROOT).join(project)
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn set_mode(_path: &Path, _mode: u32) -> io::Result<()> {
    Ok(())
}

/// Write `files` for a project and remove those that neither they nor `before`,
/// the compose file being replaced, name.
pub fn write(
    mount_root: &Path,
    project: &str,
    files: &[&FileSpec],
    before: &str,
) -> io::Result<()> {
    let dir = dir(mount_root, project);
    if files.is_empty() && !dir.exists() {
        return Ok(());
    }
    std::fs::create_dir_all(&dir)?;
    set_mode(&mount_root.join(ROOT), 0o700)?;
    for file in files {
        // Renamed into place, so a container never opens half of one.
        let staged = dir.join(format!("{}.new", file.id));
        let _ = std::fs::remove_file(&staged);
        let mut out = std::fs::File::create(&staged)?;
        out.write_all(file.content.as_bytes())?;
        out.sync_all()?;
        set_mode(&staged, 0o444)?;
        std::fs::rename(&staged, dir.join(&file.id))?;
    }
    for entry in std::fs::read_dir(&dir)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !files.iter().any(|file| file.id == name) && !before.contains(&name) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    Ok(())
}

/// Remove everything written for a project.
pub fn forget(mount_root: &Path, project: &str) {
    let _ = std::fs::remove_dir_all(dir(mount_root, project));
}

/// Whether the engine still has a container of the project, running or not.
/// True when it would not say: files something may still mount are kept.
fn has_containers(project: &str) -> bool {
    Command::new("docker")
        .args(["ps", "-aq", "--filter"])
        .arg(format!("label=com.docker.compose.project={project}"))
        .stdin(Stdio::null())
        .output()
        .map(|out| !out.status.success() || !out.stdout.trim_ascii().is_empty())
        .unwrap_or(true)
}

/// The output of taking a project down, which forgets its files once it ends.
pub struct ForgetAfter {
    inner: Box<dyn Read + Send>,
    pending: Option<(PathBuf, String)>,
}

impl ForgetAfter {
    pub fn new(inner: Box<dyn Read + Send>, mount_root: &Path, project: &str) -> Self {
        let pending = dir(mount_root, project)
            .exists()
            .then(|| (mount_root.to_path_buf(), project.to_string()));
        Self { inner, pending }
    }
}

impl Read for ForgetAfter {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let count = self.inner.read(buf)?;
        if count == 0 && !buf.is_empty() {
            if let Some((root, project)) = self.pending.take() {
                if !has_containers(&project) {
                    forget(&root, &project);
                }
            }
        }
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(id: char, path: &str, content: &str) -> FileSpec {
        FileSpec {
            id: id.to_string().repeat(32),
            path: path.into(),
            content: content.into(),
        }
    }

    #[test]
    fn takes_only_plain_absolute_paths() {
        for ok in ["/etc/nginx/nginx.conf", "/app/.env", "/a@b+c-d_e"] {
            assert!(valid_path(ok), "{ok}");
        }
        for bad in [
            "",
            "/",
            "etc/x",
            "/etc/",
            "/etc//x",
            "/etc/../x",
            "/a/./b",
            "/a b",
            "/a:ro",
            "/a$B",
            "/a\nb",
            "/proc/x",
            "/sys/x",
            "/dev/sda",
        ] {
            assert!(!valid_path(bad), "{bad}");
        }
    }

    #[test]
    fn refuses_a_repeated_path_a_bad_id_and_too_much() {
        assert!(validate(&[file('a', "/x", "1"), file('b', "/y", "2")]).is_ok());
        assert!(validate(&[file('a', "/x", "1"), file('b', "/x", "2")]).is_err());
        assert!(validate(&[file('z', "/x", "1")]).is_err());
        assert!(validate(&[file('a', "/x", &"x".repeat(MAX_BYTES + 1))]).is_err());
    }

    #[test]
    fn no_volume_reaches_the_folder() {
        assert!(is_reserved(".service-files/polaris-1/a"));
        assert!(is_reserved("./.service-files"));
        assert!(!is_reserved("0190/.service-files"));
    }

    #[test]
    fn keeps_what_the_running_version_mounts_and_drops_the_rest() {
        let root = std::env::temp_dir().join(format!("polaris-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let first = file('a', "/x", "1");
        let second = file('b', "/x", "2");
        let third = file('c', "/x", "3");
        write(&root, "p", &[&first], "").unwrap();
        write(&root, "p", &[&second], &first.id).unwrap();
        assert!(dir(&root, "p").join(&first.id).exists());
        write(&root, "p", &[&third], &second.id).unwrap();
        assert!(!dir(&root, "p").join(&first.id).exists());
        assert!(dir(&root, "p").join(&second.id).exists());
        assert_eq!(
            std::fs::read_to_string(dir(&root, "p").join(&third.id)).unwrap(),
            "3"
        );
        forget(&root, "p");
        assert!(!dir(&root, "p").exists());
        // A service without files leaves nothing behind.
        write(&root, "q", &[], "").unwrap();
        assert!(!dir(&root, "q").exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
