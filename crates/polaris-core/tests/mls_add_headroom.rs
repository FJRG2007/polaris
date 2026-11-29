//! Large groups, part three (ledger row 12 of docs/chat-e2ee-mls.md): the
//! freeze a group of never-opened members reaches. Adds need no path (RFC
//! 9420, 12.4), so one device can keep adding while its newcomers' devices
//! stay closed; each of them sits under a blank parent and is encrypted to
//! one by one by every later commit (4.2), and only its own commit fills that
//! parent. Past what the commit limit takes in path ciphertexts no removal,
//! fill or join in the group fits, so its sends are held for good.
//! `add_headroom` bounds those members: a device adds only while the tree's
//! exposed nodes stay under `exposure_budget` of the limit, and everybody
//! else joins by an external commit of their own on first open, which fills
//! their path. Run at a twentieth of the real limit, so the shape of a
//! 10,000-member channel is reached with some hundred members.

use polaris_core::mls::{exposure_budget, ErrorKind, Member, POLARIS_CIPHERSUITE};

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;

const GROUP: &[u8] = b"polaris/chat/add-headroom";
/// A twentieth of the route's 1 MiB: 22 exposed nodes of budget.
const LIMIT: usize = 52 * 1024;
/// Never-opened members wanted in the conversation: about 2.5 times what the
/// limit takes in path ciphertexts, as 10,000 is to the real one.
const NEWCOMERS: usize = 110;
const BATCH: usize = 10;

fn seed(tag: &str) -> [u8; 32] {
    let mut seed = [0u8; 32];
    for (i, byte) in tag.bytes().enumerate() {
        seed[i % 32] ^= byte.rotate_left(i as u32 % 8);
    }
    seed[31] ^= tag.len() as u8;
    seed
}

fn member(name: &str) -> Member {
    let member = Member::new(name.as_bytes(), POLARIS_CIPHERSUITE, seed(name)).expect("member");
    member.set_commit_limit(LIMIT);
    member
}

/// `alice` adds `NEWCOMERS` people in batches; `probe`, the first one, joins
/// by Welcome and stays current, the rest never open. With `bounded`, a batch
/// is cut to `add_headroom` and whoever it leaves out joins by external
/// commit (and so fills its path), as `reconcile` and `ensureGroup` do.
/// Returns `probe` and how many joined each way.
fn grow(alice: &Member, tag: &str, bounded: bool) -> (Member, usize, usize) {
    alice.create_group(GROUP).unwrap();
    let probe = member(&format!("{tag}-probe"));
    let out = alice
        .add_members(GROUP, &[probe.key_package().unwrap()])
        .unwrap();
    alice.merge_pending_commit(GROUP).unwrap();
    probe
        .join_by_welcome_with_tree(&out.welcome.unwrap(), out.ratchet_tree.as_deref())
        .unwrap();
    let (mut added, mut joined, mut next) = (1, 0, 1);
    while next < NEWCOMERS {
        let wanted = BATCH.min(NEWCOMERS - next);
        let room = if bounded {
            alice.add_headroom(GROUP).unwrap() as usize
        } else {
            wanted
        };
        let take = wanted.min(room);
        if take > 0 {
            let packages: Vec<Vec<u8>> = (next..next + take)
                .map(|i| member(&format!("{tag}-{i}")).key_package().unwrap())
                .collect();
            let out = alice.add_members(GROUP, &packages).unwrap();
            assert!(out.commit.len() <= LIMIT, "an add passed the limit");
            alice.merge_pending_commit(GROUP).unwrap();
            probe.process(GROUP, &out.commit).unwrap();
            added += take;
        }
        // The rest open the conversation and join on their own.
        for i in next + take..next + wanted {
            let joiner = member(&format!("{tag}-{i}"));
            let (info, tree) = alice.group_info_parts(GROUP).unwrap();
            let (_, commit) = joiner
                .join_by_external_commit_with_tree(&info, tree.as_deref())
                .unwrap();
            assert!(
                commit.len() <= LIMIT,
                "an external join of {} bytes passed the limit",
                commit.len()
            );
            alice.process(GROUP, &commit).unwrap();
            probe.process(GROUP, &commit).unwrap();
            joined += 1;
        }
        next += wanted;
    }
    assert_eq!(alice.members(GROUP).unwrap().len(), NEWCOMERS + 1);
    (probe, added, joined)
}

#[test]
fn the_budget_scales_with_the_limit() {
    assert_eq!(exposure_budget(1024 * 1024), 436);
    assert_eq!(exposure_budget(LIMIT), 22);
}

#[test]
fn without_a_bound_never_opened_members_freeze_the_group() {
    let alice = member("alice");
    let (probe, added, _) = grow(&alice, "open", false);
    assert_eq!(added, NEWCOMERS);
    assert!(alice.exposed_nodes(GROUP).unwrap() as usize >= NEWCOMERS / 2);
    assert_eq!(alice.add_headroom(GROUP).unwrap(), 0);
    // The probe opens and fills, or somebody leaves: neither fits.
    match probe.self_update(GROUP) {
        Err(error) => assert_eq!(error.kind, ErrorKind::CommitTooLarge, "{error}"),
        Ok(out) => panic!("a fill of {} bytes fitted", out.commit.len()),
    }
    let last = alice.members(GROUP).unwrap().last().unwrap().leaf;
    match probe.remove_members(GROUP, &[last]) {
        Err(error) => assert_eq!(error.kind, ErrorKind::CommitTooLarge, "{error}"),
        Ok(out) => panic!("a removal of {} bytes fitted", out.commit.len()),
    }
}

#[test]
fn bounded_adds_keep_every_commit_under_the_limit() {
    let alice = member("alice");
    let (probe, added, joined) = grow(&alice, "bounded", true);
    assert!(joined > 0, "the bound never cut a batch");
    assert!(added < NEWCOMERS);
    let budget = exposure_budget(LIMIT);
    assert!(alice.exposed_nodes(GROUP).unwrap() <= budget + BATCH as u32);
    // Every member can still fill, remove and be removed.
    let fill = probe.self_update(GROUP).unwrap();
    assert!(fill.commit.len() <= LIMIT);
    probe.merge_pending_commit(GROUP).unwrap();
    alice.process(GROUP, &fill.commit).unwrap();
    let last = alice.members(GROUP).unwrap().last().unwrap().leaf;
    let removal = alice.remove_members(GROUP, &[last]).unwrap();
    assert!(removal.commit.len() <= LIMIT);
    alice.merge_pending_commit(GROUP).unwrap();
    probe.process(GROUP, &removal.commit).unwrap();
    assert_eq!(
        probe.epoch_authenticator(GROUP).unwrap(),
        alice.epoch_authenticator(GROUP).unwrap()
    );
}
