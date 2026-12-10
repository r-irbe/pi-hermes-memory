# Installing the r-irbe skill-convention fork

This fork (`github.com/r-irbe/pi-hermes-memory`, branch `r-irbe/skill-convention`)
is upstream `chandra447/pi-hermes-memory` v0.12.0 plus the ops skills
convention (`r-irbe/ops` `skills/CONVENTION.md`, decision D-121):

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
  `last_reviewed`. With no arguments it lists the staged skills. The agent
  cannot reach it, because `skill_manage` has no approve action.

The live package today is `npm:pi-hermes-memory` 0.11.0. Switching to the fork
also picks up the upstream 0.11.0 to 0.12.0 changes (see `CHANGELOG.md`). The
skill files themselves did not change upstream between those versions.

All steps below are for the operator. Nothing here has been run against `~/.pi`.

## 1. Switch the package to the fork

Pinned git tag (recommended; Pi installs the runtime dependencies, including
`better-sqlite3`). In `~/.pi/agent/settings.json`, replace the entry

```json
"npm:pi-hermes-memory",
```

with

```json
"git:github.com/r-irbe/pi-hermes-memory@v0.12.0-r-irbe.1",
```

Keep only one of the two entries. Pi identifies npm packages by name and git
packages by URL, so with both entries the extension would load twice.

Alternative (local checkout, loaded in place; Pi does not install its
dependencies, so install them first):

```bash
cd ~/code/pi-hermes-memory && git checkout v0.12.0-r-irbe.1 && npm ci --omit=dev
```

```json
"/Users/radu/code/pi-hermes-memory",
```

Syntax reference: `docs/packages.md` in the Pi install
(`git:github.com/<owner>/<repo>@<ref>`; tags and commits are pinned, and local
paths load "from the resolved path without copying").

## 2. Reload

In a Pi session, run `/reload` (or restart Pi). Then check:

- the startup diagnostics show no pi-hermes-memory error;
- `pi list` shows `git:github.com/r-irbe/pi-hermes-memory@v0.12.0-r-irbe.1`, not `npm:pi-hermes-memory`;
- `/memory-skill-approve` with no arguments prints its usage line, which proves the fork is loaded.

## 3. Run the migration

`scripts/migrate-convention-skills.py` installs the six skills from ops
`skills/migrated/` as `status: approved`, with `approved_by: "operator (D-121)"`
and `approved_on`/`last_reviewed` set to `2026-12-10`. If a source copy is still
`staged` (ops `main` before `skills/adopt-2026-12-10` is merged), the script
promotes it in the installed copy. If it is already approved, the script
installs it as it is. Before writing anything it validates the staged copies;
it backs up the live directories first, and it validates again after the
install, restoring the backup automatically if that check fails.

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

This restores each of the six directories exactly as it was backed up. A
directory that did not exist before is removed. Run `/reload` afterwards.

Package (back to upstream npm): in `~/.pi/agent/settings.json`, replace the fork
entry with `"npm:pi-hermes-memory"` again, then run `/reload`. The upstream
0.11.0 code still loads the migrated skills (its line parser reads `name`,
`description` and `version`, and turns the indented `provenance` items into
stray keys that nothing uses). But its first `skill_manage patch` or `update`
on a skill rewrites the frontmatter and drops the convention keys
(`skills/proposals/README.md` in ops). So roll back the skills too, or avoid
skill edits until you switch back.
