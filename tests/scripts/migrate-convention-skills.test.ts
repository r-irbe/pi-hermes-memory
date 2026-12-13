import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// Runs scripts/migrate-convention-skills.py against a temp agent root, a temp
// source of the six skills and a stub validator. Nothing touches ~/.pi.

const SCRIPT = path.resolve("scripts/migrate-convention-skills.py");
const GLOBAL_SKILLS = ["gh-bulk-cleanup-review-gate", "quiet-window-benchmarks", "secret-scan-triage-redacted", "subagent-long-run-resume"];
const PROJECT_SKILLS = ["mta-facing-tacit-mui-gate", "ops-multi-writer-worktrees"];
const PYTHON = spawnSync("python3", ["--version"]).status === 0 ? "python3" : undefined;

const roots: string[] = [];
after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function read(file: string): string {
  return fs.readFileSync(file, "utf8");
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "migrate-skills-"));
  roots.push(root);
  const source = path.join(root, "ops", "skills", "migrated");
  for (const slug of [...GLOBAL_SKILLS, ...PROJECT_SKILLS]) {
    write(
      path.join(source, slug, "SKILL.md"),
      `---\nname: "${slug}"\ndescription: "d"\nversion: "1.0.0"\nstatus: staged\ncreated: "2026-12-01"\nupdated: "2026-12-02"\n---\n\n# ${slug}\n`,
    );
    write(path.join(source, slug, "evals", "eval.md"), "# eval\n");
  }
  // Stub validator: fails when a given skill directory has a FAIL marker file, or, once
  // <root>/fail-live exists, when it is asked about the installed (live) copies.
  const validator = path.join(root, "ops", "skills", "validate_skills.py");
  write(
    validator,
    [
      "import sys, os",
      `root = ${JSON.stringify(root)}`,
      "live = os.path.exists(os.path.join(root, 'fail-live')) and any(p.startswith(os.path.join(root, 'agent')) for p in sys.argv[1:])",
      "sys.exit(1 if live or any(os.path.exists(os.path.join(p, 'FAIL')) for p in sys.argv[1:]) else 0)",
      "",
    ].join("\n"),
  );
  const agentRoot = path.join(root, "agent");
  const live = (slug: string) =>
    GLOBAL_SKILLS.includes(slug)
      ? path.join(agentRoot, "pi-hermes-memory", "skills", slug)
      : path.join(agentRoot, "projects-memory", "code", "skills", slug);
  const backupRoot = path.join(agentRoot, "skill-migration-backups");
  const run = (...args: string[]) => {
    const result = spawnSync(
      PYTHON as string,
      [SCRIPT, "--source", source, "--validator", validator, "--agent-root", agentRoot, "--project", "code", ...args],
      { encoding: "utf8" },
    );
    return { status: result.status, out: `${result.stdout}${result.stderr}` };
  };
  const backups = () => (fs.existsSync(backupRoot) ? fs.readdirSync(backupRoot).map((name) => path.join(backupRoot, name)) : []);
  return { root, source, agentRoot, live, run, backups };
}

describe("migrate-convention-skills.py", { skip: PYTHON ? false : "python3 not available" }, () => {
  it("installs the six skills as approved and rolls back to the state before", () => {
    const f = fixture();
    write(path.join(f.live("quiet-window-benchmarks"), "SKILL.md"), "old quiet\n");
    const first = f.run();
    assert.strictEqual(first.status, 0, first.out);
    for (const slug of [...GLOBAL_SKILLS, ...PROJECT_SKILLS]) {
      const text = read(path.join(f.live(slug), "SKILL.md"));
      assert.match(text, /^status: approved$/m);
      assert.match(text, /^approved_by: "operator \(D-121\)"$/m);
      assert.match(text, /^approved_on: "2026-12-10"$/m);
    }
    const [backupDir] = f.backups();
    const rolled = spawnSync(PYTHON as string, [SCRIPT, "--rollback", backupDir], { encoding: "utf8" });
    assert.strictEqual(rolled.status, 0, rolled.stderr);
    assert.strictEqual(read(path.join(f.live("quiet-window-benchmarks"), "SKILL.md")), "old quiet\n");
    assert.ok(!fs.existsSync(f.live("gh-bulk-cleanup-review-gate")));
    assert.ok(!fs.existsSync(f.live("ops-multi-writer-worktrees")));
  });

  it("is idempotent: a second run changes nothing and writes no backup", () => {
    const f = fixture();
    assert.strictEqual(f.run().status, 0);
    const before = read(path.join(f.live("subagent-long-run-resume"), "SKILL.md"));
    assert.strictEqual(f.backups().length, 1);
    const second = f.run();
    assert.strictEqual(second.status, 0, second.out);
    assert.match(second.out, /already installed; nothing to do/);
    assert.strictEqual(f.backups().length, 1);
    assert.strictEqual(read(path.join(f.live("subagent-long-run-resume"), "SKILL.md")), before);

    // Only a skill that differs is backed up and replaced.
    write(path.join(f.live("secret-scan-triage-redacted"), "SKILL.md"), "edited\n");
    const third = f.run();
    assert.strictEqual(third.status, 0, third.out);
    assert.match(third.out, /secret-scan-triage-redacted -> .* \(replaces existing\)/);
    assert.match(third.out, /quiet-window-benchmarks -> .* \(unchanged\)/);
    const manifests = f.backups().map((dir) => JSON.parse(read(path.join(dir, "manifest.json"))));
    assert.strictEqual(manifests.length, 2);
    const slugs = manifests.map((m: { entries: Array<{ slug: string }> }) => m.entries.map((e) => e.slug));
    assert.ok(
      slugs.some((list) => list.length === 1 && list[0] === "secret-scan-triage-redacted"),
      `the third run backs up only the changed skill: ${JSON.stringify(slugs)}`,
    );
  });

  it("restores the backup and re-raises when the install fails part-way", () => {
    const f = fixture();
    write(path.join(f.live("quiet-window-benchmarks"), "SKILL.md"), "old quiet\n");
    // A file where the project skills directory should be makes the project installs fail after the globals.
    write(path.join(f.agentRoot, "projects-memory", "code", "skills"), "not a directory\n");
    const result = f.run();
    assert.notStrictEqual(result.status, 0);
    assert.match(result.out, /install failed; restoring from/);
    assert.match(result.out, /Traceback/);
    assert.strictEqual(read(path.join(f.live("quiet-window-benchmarks"), "SKILL.md")), "old quiet\n");
    assert.ok(!fs.existsSync(f.live("gh-bulk-cleanup-review-gate")));
  });

  it("installs nothing when the staged copies fail validation", () => {
    const f = fixture();
    write(path.join(f.source, "ops-multi-writer-worktrees", "FAIL"), "");
    const result = f.run();
    assert.strictEqual(result.status, 1);
    assert.match(result.out, /staged skills fail validate_skills.py; nothing was installed/);
    assert.deepStrictEqual(f.backups(), []);
    assert.ok(!fs.existsSync(f.live("quiet-window-benchmarks")));
  });

  it("restores the backup when the installed skills fail validation", () => {
    const f = fixture();
    write(path.join(f.live("quiet-window-benchmarks"), "SKILL.md"), "old quiet\n");
    write(path.join(f.root, "fail-live"), "");
    const result = f.run();
    assert.strictEqual(result.status, 1);
    assert.match(result.out, /installed skills fail validation; restoring from/);
    assert.strictEqual(read(path.join(f.live("quiet-window-benchmarks"), "SKILL.md")), "old quiet\n");
    assert.ok(!fs.existsSync(f.live("mta-facing-tacit-mui-gate")));
  });

  it("--rollback refuses manifests that name anything but the six skills at their store paths", () => {
    const f = fixture();
    const victim = path.join(f.root, "victim");
    write(path.join(victim, "keep.txt"), "keep\n");
    const cases: Array<[string, object]> = [
      ["foreign slug", { slug: "victim", live: victim, existed: false }],
      ["traversal slug", { slug: "../victim", live: victim, existed: false }],
      ["six slug, foreign path", { slug: "quiet-window-benchmarks", live: path.join(victim, "quiet-window-benchmarks"), existed: false }],
      ["six slug, wrong store", { slug: "quiet-window-benchmarks", live: path.join(f.root, "x", "skills", "quiet-window-benchmarks"), existed: false }],
      ["relative path", { slug: "quiet-window-benchmarks", live: "pi-hermes-memory/skills/quiet-window-benchmarks", existed: false }],
      ["missing backup copy", { slug: "quiet-window-benchmarks", live: f.live("quiet-window-benchmarks"), existed: true }],
    ];
    write(path.join(victim, "quiet-window-benchmarks", "SKILL.md"), "keep\n");
    write(path.join(f.live("ops-multi-writer-worktrees"), "SKILL.md"), "live\n");
    for (const [label, bad] of cases) {
      const backupDir = path.join(f.root, `backup-${label.replace(/\W+/g, "-")}`);
      // The valid entry comes first: nothing is restored or removed unless every entry passes.
      write(
        path.join(backupDir, "manifest.json"),
        JSON.stringify({ entries: [{ slug: "ops-multi-writer-worktrees", live: f.live("ops-multi-writer-worktrees"), existed: false }, bad] }),
      );
      const result = spawnSync(PYTHON as string, [SCRIPT, "--rollback", backupDir], { encoding: "utf8" });
      assert.strictEqual(result.status, 2, `${label}: ${result.stdout}${result.stderr}`);
      assert.match(result.stderr, /refusing to roll back .*nothing restored/, label);
      assert.strictEqual(read(path.join(victim, "keep.txt")), "keep\n", label);
      assert.strictEqual(read(path.join(victim, "quiet-window-benchmarks", "SKILL.md")), "keep\n", label);
      assert.strictEqual(read(path.join(f.live("ops-multi-writer-worktrees"), "SKILL.md")), "live\n", label);
    }
  });
});
