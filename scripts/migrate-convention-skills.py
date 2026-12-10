#!/usr/bin/env python3
"""Install the six skills-convention skills from ops skills/migrated/ into the
live pi-hermes-memory skill stores as status: approved (ops decision D-121).

Every live skill directory that will be replaced is first copied into a
timestamped backup directory with a manifest.json; `--rollback <backup-dir>`
restores exactly that state. The installed copies are checked with ops
skills/validate_skills.py before and after the install.

Usage:
  python3 scripts/migrate-convention-skills.py [--dry-run]
      [--source ~/code/ops/skills/migrated] [--validator <ops>/skills/validate_skills.py]
      [--agent-root ~/.pi/agent] [--project code] [--approved-by "operator (D-121)"]
      [--approved-on 2026-12-10] [--backup-root <agent-root>/skill-migration-backups]
  python3 scripts/migrate-convention-skills.py --rollback <backup-dir>

Stdlib only. Run it yourself; nothing here runs automatically.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

GLOBAL_SKILLS = (
    "gh-bulk-cleanup-review-gate",
    "quiet-window-benchmarks",
    "secret-scan-triage-redacted",
    "subagent-long-run-resume",
)
PROJECT_SKILLS = (
    "mta-facing-tacit-mui-gate",
    "ops-multi-writer-worktrees",
)
APPROVAL_KEYS = ("last_reviewed", "approved_by", "approved_on")
D121_DATE = "2026-12-10"  # the operator adopted the six skills in ops decision D-121 on this date


def live_targets(agent_root: Path, project: str) -> dict[str, Path]:
    targets = {slug: agent_root / "pi-hermes-memory" / "skills" / slug for slug in GLOBAL_SKILLS}
    targets.update({slug: agent_root / "projects-memory" / project / "skills" / slug for slug in PROJECT_SKILLS})
    return targets


def approve_frontmatter(text: str, approved_by: str, approved_on: str) -> str:
    """Set status: approved plus last_reviewed/approved_by/approved_on (flat YAML, CONVENTION section 2)."""
    lines = text.split("\n")
    if not lines or lines[0] != "---" or "---" not in lines[1:]:
        raise ValueError("frontmatter missing")
    end = lines.index("---", 1)
    head = [line for line in lines[1:end] if not re.match(rf"^({'|'.join(APPROVAL_KEYS)}):", line)]
    status_idx = next((i for i, line in enumerate(head) if line.startswith("status:")), None)
    if status_idx is None:
        raise ValueError("status key missing")
    head[status_idx] = "status: approved"
    updated_idx = next((i for i, line in enumerate(head) if line.startswith("updated:")), status_idx)
    approval = [
        f'last_reviewed: "{approved_on}"',
        f"approved_by: {json.dumps(approved_by)}",
        f'approved_on: "{approved_on}"',
    ]
    head[updated_idx + 1:updated_idx + 1] = approval
    return "\n".join(["---", *head, *lines[end:]])


def run_validator(validator: Path, paths: list[Path]) -> bool:
    result = subprocess.run([sys.executable, str(validator), *map(str, paths)], capture_output=True, text=True)
    sys.stdout.write(result.stdout)
    sys.stderr.write(result.stderr)
    return result.returncode == 0


def stage(source: Path, staging: Path, approved_by: str, approved_on: str) -> list[Path]:
    staged: list[Path] = []
    for slug in (*GLOBAL_SKILLS, *PROJECT_SKILLS):
        src = source / slug
        if not (src / "SKILL.md").is_file() or not (src / "evals" / "eval.md").is_file():
            raise SystemExit(f"error: {src} needs SKILL.md and evals/eval.md")
        dst = staging / slug
        shutil.copytree(src, dst)
        skill_md = dst / "SKILL.md"
        text = skill_md.read_text(encoding="utf-8")
        if re.search(r"^status: approved$", text, flags=re.MULTILINE):
            print(f"  {slug}: source already approved, installed as is")
        else:
            skill_md.write_text(approve_frontmatter(text, approved_by, approved_on), encoding="utf-8")
            print(f"  {slug}: set status: approved, approved_by {approved_by!r}, approved_on {approved_on}")
        staged.append(dst)
    return staged


def backup(targets: dict[str, Path], backup_dir: Path) -> None:
    entries = []
    for slug, live in targets.items():
        existed = live.exists()
        if existed:
            shutil.copytree(live, backup_dir / "skills" / slug)
        entries.append({"slug": slug, "live": str(live), "existed": existed})
    (backup_dir / "manifest.json").write_text(json.dumps({"created": dt.datetime.now().isoformat(), "entries": entries}, indent=2) + "\n", encoding="utf-8")


def rollback(backup_dir: Path) -> int:
    manifest = json.loads((backup_dir / "manifest.json").read_text(encoding="utf-8"))
    for entry in manifest["entries"]:
        live = Path(entry["live"])
        if live.exists():
            shutil.rmtree(live)
        if entry["existed"]:
            shutil.copytree(backup_dir / "skills" / entry["slug"], live)
            print(f"restored {live}")
        else:
            print(f"removed {live} (did not exist before)")
    return 0


def main() -> int:
    home = Path.home()
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", type=Path, default=home / "code" / "ops" / "skills" / "migrated")
    parser.add_argument("--validator", type=Path, help="default: <source>/../validate_skills.py")
    parser.add_argument("--agent-root", type=Path, default=home / ".pi" / "agent")
    parser.add_argument("--project", default="code", help="projects-memory project for the 2 project skills")
    parser.add_argument("--approved-by", default="operator (D-121)")
    parser.add_argument("--approved-on", default=D121_DATE)
    parser.add_argument("--backup-root", type=Path, help="default: <agent-root>/skill-migration-backups")
    parser.add_argument("--dry-run", action="store_true", help="stage and validate only; write nothing live")
    parser.add_argument("--rollback", type=Path, metavar="BACKUP_DIR", help="restore the live skills from a backup")
    args = parser.parse_args()

    if args.rollback:
        return rollback(args.rollback.expanduser())

    source = args.source.expanduser()
    validator = (args.validator or source.parent / "validate_skills.py").expanduser()
    agent_root = args.agent_root.expanduser()
    if not validator.is_file():
        raise SystemExit(f"error: validator not found: {validator}")
    targets = live_targets(agent_root, args.project)

    with tempfile.TemporaryDirectory(prefix="skill-migration-") as tmp:
        print(f"staging from {source}")
        staged = stage(source, Path(tmp), args.approved_by, args.approved_on)
        print("validating staged copies")
        if not run_validator(validator, staged):
            print("error: staged skills fail validate_skills.py; nothing was installed", file=sys.stderr)
            return 1

        for slug, live in targets.items():
            print(f"  {slug} -> {live}{' (replaces existing)' if live.exists() else ' (new)'}")
        if args.dry_run:
            print("dry run: nothing written")
            return 0

        backup_root = (args.backup_root or agent_root / "skill-migration-backups").expanduser()
        backup_root.mkdir(parents=True, exist_ok=True)
        backup_dir = Path(tempfile.mkdtemp(prefix=dt.datetime.now().strftime("%Y%m%dT%H%M%S-"), dir=backup_root))
        backup(targets, backup_dir)
        print(f"backup written to {backup_dir}")

        for dst in staged:
            live = targets[dst.name]
            if live.exists():
                shutil.rmtree(live)
            live.parent.mkdir(parents=True, exist_ok=True)
            shutil.copytree(dst, live)

    print("validating installed skills")
    if not run_validator(validator, list(targets.values())):
        print(f"error: installed skills fail validation; restoring from {backup_dir}", file=sys.stderr)
        rollback(backup_dir)
        return 1
    print(f"done. Roll back with: python3 {Path(__file__).resolve()} --rollback {backup_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
