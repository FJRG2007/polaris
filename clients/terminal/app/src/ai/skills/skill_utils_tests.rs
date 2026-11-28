use std::path::PathBuf;

use ai::skills::{ParsedSkill, SkillProvider, SkillScope};
use pterm_util::host_id::HostId;
use pterm_util::local_or_remote_path::LocalOrRemotePath;
use pterm_util::remote_path::RemotePath;
use pterm_util::standardized_path::StandardizedPath;

use super::*;

fn remote_location(path: &str) -> LocalOrRemotePath {
    LocalOrRemotePath::Remote(RemotePath::new(
        HostId::new("remote-host".to_string()),
        StandardizedPath::try_new(path).unwrap(),
    ))
}

#[test]
fn skill_path_from_unix_encoded_remote_location() {
    let location = remote_location("/repo/.agents/skills/deploy/scripts/run.sh");

    assert_eq!(
        skill_path_from_location(&location),
        Some(remote_location("/repo/.agents/skills/deploy/SKILL.md"))
    );
}

#[test]
fn skill_path_from_windows_encoded_remote_location() {
    let location = remote_location(r"C:\repo\.agents\skills\deploy\scripts\run.ps1");

    assert_eq!(
        skill_path_from_location(&location),
        Some(remote_location(r"C:\repo\.agents\skills\deploy\SKILL.md"))
    );
}
#[test]
fn test_unique_skills_dedupes_identical_skills_same_dir() {
    let shared_skill_dir = PathBuf::from("/home/user");
    let skill_path1 = shared_skill_dir.join(".agents/skills/my-skill/SKILL.md");
    let skill_path2 = shared_skill_dir.join(".claude/skills/my-skill/SKILL.md");

    let content = "---\nname: test-skill\ndescription: A test skill\n---\nContent here";
    let skill = ParsedSkill {
        path: LocalOrRemotePath::Local(skill_path1.clone()),
        name: "test-skill".to_string(),
        description: "A test skill".to_string(),
        content: content.to_string(),
        line_range: Some(8..18),
        provider: SkillProvider::Agents,
        scope: SkillScope::Home,
    };

    let skill2 = ParsedSkill {
        path: LocalOrRemotePath::Local(skill_path2.clone()),
        name: "test-skill".to_string(),
        description: "A test skill".to_string(),
        content: content.to_string(),
        line_range: Some(8..18),
        provider: SkillProvider::Claude,
        scope: SkillScope::Home,
    };

    let mut skills_by_path = HashMap::new();
    skills_by_path.insert(LocalOrRemotePath::Local(skill_path1.clone()), skill);
    skills_by_path.insert(LocalOrRemotePath::Local(skill_path2.clone()), skill2);

    let skill_paths = vec![
        (
            LocalOrRemotePath::Local(shared_skill_dir.clone()),
            LocalOrRemotePath::Local(skill_path1),
        ),
        (
            LocalOrRemotePath::Local(shared_skill_dir),
            LocalOrRemotePath::Local(skill_path2),
        ),
    ];

    let result = unique_skills(&skill_paths, &skills_by_path);
    assert_eq!(result.len(), 1);
    // Agents has higher priority (index 0) than Claude, so it should be preferred
    assert_eq!(result[0].provider, SkillProvider::Agents);
}

#[test]
fn test_unique_skills_does_not_dedupe_different_dirs() {
    let home_dir = PathBuf::from("/home/user");
    let project_dir = PathBuf::from("/home/user/projects/repo");
    let home_path = home_dir.join(".agents/skills/my-skill/SKILL.md");
    let project_path = project_dir.join(".agents/skills/my-skill/SKILL.md");

    let content = "---\nname: test-skill\ndescription: A test skill\n---\nContent here";
    let home_skill = ParsedSkill {
        path: LocalOrRemotePath::Local(home_path.clone()),
        name: "test-skill".to_string(),
        description: "A test skill".to_string(),
        content: content.to_string(),
        line_range: Some(8..18),
        provider: SkillProvider::Agents,
        scope: SkillScope::Home,
    };

    let project_skill = ParsedSkill {
        path: LocalOrRemotePath::Local(project_path.clone()),
        name: "test-skill".to_string(),
        description: "A test skill".to_string(),
        content: content.to_string(),
        line_range: Some(8..18),
        provider: SkillProvider::Agents,
        scope: SkillScope::Project,
    };

    let mut skills_by_path = HashMap::new();
    skills_by_path.insert(LocalOrRemotePath::Local(home_path.clone()), home_skill);
    skills_by_path.insert(
        LocalOrRemotePath::Local(project_path.clone()),
        project_skill,
    );

    let skill_paths = vec![
        (
            LocalOrRemotePath::Local(home_dir),
            LocalOrRemotePath::Local(home_path),
        ),
        (
            LocalOrRemotePath::Local(project_dir),
            LocalOrRemotePath::Local(project_path),
        ),
    ];

    let result = unique_skills(&skill_paths, &skills_by_path);
    assert_eq!(
        result.len(),
        2,
        "Skills with same content but different directories should not be deduped"
    );
}

#[test]
fn test_unique_skills_does_not_dedupe_different_content() {
    let shared_skill_dir = PathBuf::from("/home/user");
    let skill_path1 = shared_skill_dir.join(".agents/skills/my-skill/SKILL.md");
    let skill_path2 = shared_skill_dir.join(".claude/skills/my-skill/SKILL.md");

    let content1 = "---\nname: test-skill\ndescription: A test skill\n---\nContent here";
    let content2 = "---\nname: test-skill\ndescription: A test skill\n---\nDifferent content";

    let skill1 = ParsedSkill {
        path: LocalOrRemotePath::Local(skill_path1.clone()),
        name: "test-skill".to_string(),
        description: "A test skill".to_string(),
        content: content1.to_string(),
        line_range: Some(8..18),
        provider: SkillProvider::Agents,
        scope: SkillScope::Home,
    };

    let skill2 = ParsedSkill {
        path: LocalOrRemotePath::Local(skill_path2.clone()),
        name: "test-skill".to_string(),
        description: "A test skill".to_string(),
        content: content2.to_string(),
        line_range: Some(8..18),
        provider: SkillProvider::Claude,
        scope: SkillScope::Home,
    };

    let mut skills_by_path = HashMap::new();
    skills_by_path.insert(LocalOrRemotePath::Local(skill_path1.clone()), skill1);
    skills_by_path.insert(LocalOrRemotePath::Local(skill_path2.clone()), skill2);

    let skill_paths = vec![
        (
            LocalOrRemotePath::Local(shared_skill_dir.clone()),
            LocalOrRemotePath::Local(skill_path1),
        ),
        (
            LocalOrRemotePath::Local(shared_skill_dir),
            LocalOrRemotePath::Local(skill_path2),
        ),
    ];

    let result = unique_skills(&skill_paths, &skills_by_path);
    assert_eq!(
        result.len(),
        2,
        "Skills with different content should not be deduped even if same directory and name"
    );
}

#[test]
fn test_unique_skills_prefers_polaris_terminal_over_rook_in_same_repo() {
    let repo = PathBuf::from("/home/user/repo");
    let other_repo = PathBuf::from("/home/user/other");
    let skill = |path: &PathBuf, name: &str, content: &str| ParsedSkill {
        path: LocalOrRemotePath::Local(path.clone()),
        name: name.to_string(),
        description: "A test skill".to_string(),
        content: content.to_string(),
        line_range: None,
        provider: SkillProvider::Pterm,
        scope: SkillScope::Project,
    };
    let current = repo.join(".polaris/terminal/skills/deploy/SKILL.md");
    let legacy = repo.join(".rook/skills/deploy/SKILL.md");
    let legacy_only = repo.join(".rook/skills/lint/SKILL.md");
    let other_legacy = other_repo.join(".rook/skills/deploy/SKILL.md");

    let mut skills_by_path = HashMap::new();
    // Different content, so only the folder rule can make them one.
    skills_by_path.insert(
        LocalOrRemotePath::Local(current.clone()),
        skill(&current, "deploy", "new"),
    );
    skills_by_path.insert(
        LocalOrRemotePath::Local(legacy.clone()),
        skill(&legacy, "deploy", "old"),
    );
    skills_by_path.insert(
        LocalOrRemotePath::Local(legacy_only.clone()),
        skill(&legacy_only, "lint", "lint"),
    );
    skills_by_path.insert(
        LocalOrRemotePath::Local(other_legacy.clone()),
        skill(&other_legacy, "deploy", "old"),
    );
    let skill_paths: Vec<_> = [
        (&repo, current.clone()),
        (&repo, legacy),
        (&repo, legacy_only.clone()),
        (&other_repo, other_legacy.clone()),
    ]
    .into_iter()
    .map(|(dir, path)| {
        (
            LocalOrRemotePath::Local(dir.clone()),
            LocalOrRemotePath::Local(path),
        )
    })
    .collect();

    let mut kept: Vec<_> = unique_skills(&skill_paths, &skills_by_path)
        .into_iter()
        .map(|descriptor| descriptor.reference)
        .collect();
    kept.sort_by_key(|reference| format!("{reference:?}"));
    let mut expected: Vec<_> = [current, legacy_only, other_legacy]
        .into_iter()
        .map(|path| SkillReference::Path(LocalOrRemotePath::Local(path)))
        .collect();
    expected.sort_by_key(|reference| format!("{reference:?}"));
    assert_eq!(kept, expected);
}
