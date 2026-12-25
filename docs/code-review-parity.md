# Code review - parity with CodeRabbit and the open-source reviewers

What a person using an AI pull-request reviewer gets from CodeRabbit, Qodo / PR-Agent, Greptile,
Cursor Bugbot, Kodus and the smaller open-source ones, and where Polaris stands. User features
only. Status is as of 2026-12-23.

Sources: CodeRabbit's docs (review commands, review instructions, configuration), its real comments
on this repository's pull requests, PR-Agent's README and tools list, vendor comparisons and the
user reports quoted from r/coderabbit, G2 and DEV Community. Vendor benchmarks favor their authors
and are not used as facts.

## What users praise and complain about

- Praised: the walkthrough comment (summary, per-file change table, sequence diagrams), a first
  review without waiting for a person, and talking to the bot in a thread.
- Complained about: noise. 15 to 30 comments per pull request, mostly style, and teams that stop
  reading every comment once that happens. The answer people reach for is a profile (chill or
  assertive), auto-pause after several reviewed commits, and measuring precision on merged PRs.
- Greptile is called the most thorough and the noisiest, Qodo precise and good at tests, Bugbot
  tied to Cursor.

## Features

| Area        | Feature                                                                                                                                                                                                                   | Polaris                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status      | One summary comment per PR, edited in place: queued, reviewing with a live checklist, posted, failed with the reason, limit reached with when the next review is available and a usage link                               | In progress: one status comment merged (#1825); live progress and a usage link in work; limit reached now waits for the reset and names it in the comment         |
| Status      | Collapsed details: run configuration (repo, branch, model, plan, profile, run id), commits reviewed, files processed                                                                                                      | In work                                                                                                                                                           |
| Walkthrough | Summary, changes table by layer and files, sequence diagram, estimated review effort, change type and severity                                                                                                            | In work, from what the run produces                                                                                                                               |
| Risk        | Merge risk with a short reason, security architecture review                                                                                                                                                              | Risk badge exists on the review; merge risk line in work                                                                                                          |
| Security    | Verified findings with reachability, exploitability, CWE and blast radius; deep and delta scans, scheduled or by hand; attack surface; dismiss with a reason                                                              | Security page (#1836); risk line not yet in the status comment. Not built: dependency and SBOM scan, runtime verification, blocking check, cross-repository scans |
| Checks      | Pre-merge checks: title, description, custom checks written in plain words                                                                                                                                                | In work (title and description); custom checks: not built                                                                                                         |
| Actions     | Checkboxes in the comment: generate unit tests (commit to the branch or a new PR), Autofix (keep fixing findings and failing CI, resolve conflicts)                                                                       | "Polaris actions" checkboxes exist (fix); folding them into the status comment and adding tests and autofix in work                                               |
| Commands    | `@bot review`, `full review`, `pause`, `resume`, `resolve`, `ignore`, `summary`, `help`, chat in a thread                                                                                                                 | To check and complete                                                                                                                                             |
| Commands    | PR-Agent: describe, improve, ask, update changelog, add docs, tests                                                                                                                                                       | ask and describe to check; changelog and docs: not built                                                                                                          |
| Learning    | Learns preferences from replies in threads and applies them later; a place to see and edit learnings                                                                                                                      | Repository memory exists; editing it from the section in work                                                                                                     |
| Settings    | Review profile chill or assertive, tone instructions, path instructions by glob, path filters, auto review on or off, review drafts, base branches, ignore labels and title keywords, auto-pause after N reviewed commits | Agent page of the section covers profile, tone and the rest; auto-pause after N commits: not built                                                                |
| UI          | Own interface: pull requests across repositories with their review state, repository settings, reports, review usage                                                                                                      | Built: Code review section in Polar (overview, pull requests, repositories, agent, usage)                                                                         |
| Config      | Settings from a file in the repository (`.coderabbit.yaml`, `.coderabbit/instructions/`) layered over the UI                                                                                                              | Not built                                                                                                                                                         |
| Context     | Full-repository context (Greptile indexes the whole repo), linked issues, other repos                                                                                                                                     | Linked read tokens exist; full index: not built                                                                                                                   |
| Platforms   | GitHub, GitLab, Bitbucket, Azure DevOps                                                                                                                                                                                   | GitHub only                                                                                                                                                       |
| Local       | Review in the terminal or editor before pushing                                                                                                                                                                           | Not built                                                                                                                                                         |

## Decisions

- Noise is the first thing that loses users: the default profile is the quiet one, and every
  setting that adds comments is opt-in.
- A setting that does not change the review is not offered.
