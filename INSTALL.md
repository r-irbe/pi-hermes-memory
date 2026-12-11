# Installing the r-irbe skill-convention fork

This fork (`github.com/r-irbe/pi-hermes-memory`, branch `r-irbe/skill-convention`)
is upstream `chandra447/pi-hermes-memory` `main` at
`8fc3f1e3d52bee14bc3ca3ac2283cdd2abf65255` plus the ops skills convention
(`r-irbe/ops` `skills/CONVENTION.md`, decision D-121). That upstream base is
release v0.12.0 plus one unreleased upstream change, the opt-in
`userMessageCustomTypes` setting (upstream #326, `CHANGELOG.md`
"Unreleased"); it is off unless configured. The fork adds:

- `skill_manage create` needs `triggers`, `when_not_to_use`, `side_effects`,
  `provenance` and `eval_cases`. It writes the convention sections in order,
  writes `evals/eval.md`, and refuses a skill that `skills/validate_skills.py`
  would reject (the same `SK-*` codes, from `src/store/skill-contract.ts`).
- Every agent write (create, patch, update) is `status: staged` and drops
  `approved_*`. A skill that met the convention must still meet it after a
  patch or update. Legacy (pre-convention) skills are still read and written;
  the tool returns their remaining `contractFindings`.
- `/memory-skill-approve <skill_id> [approved_by]` is the operator approval
  action. It sets `status: approved`, `approved_by`, `approved_on` and
  `last_reviewed`. With no arguments it lists the staged skills. It runs only
  in interactive pi (`ctx.mode === "tui"`), so `pi -p`, JSON and RPC runs are
  refused, and it asks the operator to confirm in a dialog that shows the
  skill id, the name, a diff summary and `approved_by`. `skill_manage` has no
  approve action.

What the approval guard does not cover: an agent with file tools (`write`,
`edit`, `bash`) can still edit a `SKILL.md` directly, including its `status`
and `approved_*` lines. The guarantee is about the approval command, not about
file integrity. When you review skills, check the git/diff state of the skill
directories, for example `git -C <skills dir> diff` if they are under version
control, rather than trusting `status: approved` on its own.

The live package today is `npm:pi-hermes-memory` 0.11.0. Switching to the fork
also picks up the upstream 0.11.0 to 0.12.0 changes (see `CHANGELOG.md`). The
skill files themselves did not change upstream between those versions.

All steps below are for the operator. Nothing here has been run against `~/.pi`.

## 1. Switch the package to the fork

Pin by full commit SHA. A tag can be moved after review, and a commit cannot.
The reviewed commit is the one tag `v0.12.0-r-irbe.2` points to; check that
the tag on GitHub still points there, then use the SHA, not the tag:

```bash
git -C ~/code/pi-hermes-memory fetch origin --tags
git -C ~/code/pi-hermes-memory rev-parse 'v0.12.0-r-irbe.2^{commit}'
git ls-remote https://github.com/r-irbe/pi-hermes-memory 'refs/tags/v0.12.0-r-irbe.2^{}'
# both print the same 40-hex SHA; that is <full-sha>
git -C ~/code/pi-hermes-memory diff --stat upstream/main <full-sha>
```

In `~/.pi/agent/settings.json`, replace the entry

```json
"npm:pi-hermes-memory",
```

with

```json
"git:github.com/r-irbe/pi-hermes-memory@<full-sha>",
```

Keep only one of the two entries. Pi identifies npm packages by name and git
packages by URL, so with both entries the extension would load twice.

Installing a git package runs `npm install` in Pi's checkout. That is a
network step: npm downloads the dependencies from the registry. The lockfile
marks `better-sqlite3` 13.0.3 as having an install script
(`hasInstallScript`), so npm runs its install scripts. The 13.0.3 tarball
ships prebuilt native binaries under `prebuilds/` and sets `gypfile: false`.
If the native binary fails to load at run time, the extension runs
`npm rebuild better-sqlite3` itself (`src/store/sqlite-native.ts`), which can
also use the network.

Alternative (local checkout, loaded in place; Pi does not install its
dependencies, so install them first):

```bash
cd ~/code/pi-hermes-memory && git checkout --detach <full-sha> && npm ci --omit=dev
```

```json
"/Users/radu/code/pi-hermes-memory",
```

Syntax reference: `docs/packages.md` in the Pi install
(`git:github.com/<owner>/<repo>@<ref>`; "Git tags and commits are also
pinned", and local paths load "from the resolved path without copying").

## 2. Reload

In a Pi session, run `/reload` (or restart Pi). Then check:

- the startup diagnostics show no pi-hermes-memory error;
- `pi list` shows `git:github.com/r-irbe/pi-hermes-memory@<full-sha>`, not `npm:pi-hermes-memory`;
- `/memory-skill-approve` with no arguments, typed in the interactive TUI, prints its usage line, which proves the fork is loaded.

## 3. Run the migration

`scripts/migrate-convention-skills.py` installs the six skills from ops
`skills/migrated/` as `status: approved`, with `approved_by: "operator (D-121)"`
and `approved_on`/`last_reviewed` set to `2026-12-10`. If a source copy is still
`staged` (ops `main` before `skills/adopt-2026-12-10` is merged), the script
promotes it in the installed copy. If it is already approved, the script
installs it as it is. Before writing anything it validates the staged copies;
it backs up the live directories first, and it validates again after the
install, restoring the backup automatically if that check fails. If the
install itself fails part-way (an exception while copying), it restores the
backup and then re-raises the error.

The script is idempotent. A skill whose live copy already matches the staged
copy, file for file, is left alone and is not backed up. When all six match,
a run prints `all six skills are already installed; nothing to do` and writes
nothing.

| Skill | Live location |
|---|---|
| gh-bulk-cleanup-review-gate, quiet-window-benchmarks, secret-scan-triage-redacted, subagent-long-run-resume | `~/.pi/agent/pi-hermes-memory/skills/<slug>/` |
| mta-facing-tacit-mui-gate, ops-multi-writer-worktrees | `~/.pi/agent/projects-memory/code/skills/<slug>/` |

```bash
git -C ~/code/ops pull --ff-only
cd ~/code/pi-hermes-memory        # or the Pi git checkout of the fork
python3 scripts/migrate-convention-skills.py --dry-run   # stage + validate, writes nothing
python3 scripts/migrate-convention-skills.py
```

Defaults are `--source ~/code/ops/skills/migrated`,
`--validator ~/code/ops/skills/validate_skills.py`, `--agent-root ~/.pi/agent`,
`--project code`, and `--backup-root ~/.pi/agent/skill-migration-backups`.
The script prints the backup directory (`<timestamp>-<suffix>`, containing a
`manifest.json` and a `skills/<slug>/` copy of each replaced live directory)
and the exact rollback command.

Then run `/reload` so that Pi re-reads the skill files.

## 4. Verify

```bash
python3 ~/code/ops/skills/validate_skills.py \
  ~/.pi/agent/pi-hermes-memory/skills/{gh-bulk-cleanup-review-gate,quiet-window-benchmarks,secret-scan-triage-redacted,subagent-long-run-resume} \
  ~/.pi/agent/projects-memory/code/skills/{mta-facing-tacit-mui-gate,ops-multi-writer-worktrees}
# expect: 6 skill(s), 0 error(s)
grep -L '^status: approved$' ~/.pi/agent/pi-hermes-memory/skills/*/SKILL.md ~/.pi/agent/projects-memory/code/skills/*/SKILL.md
# lists only skills outside the six (legacy skills such as audit-macos-disk-usage stay as they were)
```

Name the six skills explicitly. A whole-directory run also checks the
pre-convention skills that were not migrated (for example
`audit-macos-disk-usage` and `testable-curses-tui`), and those still fail the
convention.

In Pi, `skill_manage` with `action: "view"` and
`skill_id: "global:quiet-window-benchmarks"` should return `status: "approved"`.

## 5. Roll back

Skills only (keeps the fork):

```bash
python3 ~/code/pi-hermes-memory/scripts/migrate-convention-skills.py \
  --rollback ~/.pi/agent/skill-migration-backups/<timestamp>-<suffix>
```

This restores each directory in the backup exactly as it was. A directory
that did not exist before is removed. Run `/reload` afterwards.

Rollback acts only on the six skills. It checks every `manifest.json` entry
before it changes anything: the slug must be one of the six, and the live
path must be that skill's directory in its store
(`.../pi-hermes-memory/skills/<slug>` or
`.../projects-memory/<project>/skills/<slug>`). If any entry fails the check,
it restores nothing and exits with status 2.

Package (back to upstream npm): in `~/.pi/agent/settings.json`, replace the fork
entry with `"npm:pi-hermes-memory"` again, then run `/reload`. The upstream
0.11.0 code still loads the migrated skills (its line parser reads `name`,
`description` and `version`, and turns the indented `provenance` items into
stray keys that nothing uses). But its first `skill_manage patch` or `update`
on a skill rewrites the frontmatter and drops the convention keys
(`skills/proposals/README.md` in ops). So roll back the skills too, or avoid
skill edits until you switch back.
