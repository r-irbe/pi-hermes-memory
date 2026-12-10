/**
 * Unit tests for the skills-convention checks (mirrors ops skills/validate_skills.py).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkSkillContract,
  countEvalKinds,
  describeWithTriggers,
  formatEvalMarkdown,
  type SkillEvalCase,
} from "../../src/store/skill-contract.js";

const EVAL_CASES: SkillEvalCase[] = [
  { kind: "dispatch+", scenario: "'clean up old PRs'", required: "Selects the skill", prohibited: "Closing PRs unreviewed" },
  { kind: "dispatch+", scenario: "'delete stale branches'", required: "Selects the skill", prohibited: "Deleting without a tag" },
  { kind: "dispatch-", scenario: "'review this PR'", required: "Does not select the skill", prohibited: "Bulk closing" },
  { kind: "behaviour", scenario: "Branch has commits after merge", required: "Keep it and report", prohibited: "Deleting it" },
  { kind: "behaviour", scenario: "Operator OK missing", required: "Stop", prohibited: "Proceeding anyway" },
];

function skillMarkdown(overrides: Record<string, string | null> = {}, body?: string): string {
  const fields: Record<string, string | null> = {
    name: '"gh-cleanup"',
    description: "\"Bulk GitHub cleanup. Triggers: 'clean up old PRs', 'delete stale branches'.\"",
    version: '"1.0.0"',
    status: "staged",
    created: '"2026-12-10"',
    updated: '"2026-12-10"',
    scope: "global",
    origin: "agent-lesson",
    side_effects: "destructive",
    ...overrides,
  };
  const lines = ["---"];
  for (const [key, value] of Object.entries(fields)) {
    if (value !== null) lines.push(`${key}: ${value}`);
  }
  lines.push("provenance:", '  - "pi session 2026-12-10"', '  - "maturity: observed-once"', "---");
  lines.push(body ?? [
    "## When to Use", "Many stale PRs.", "",
    "## When NOT to Use", "A single PR review.", "",
    "## Procedure", "1. List PRs.", "2. Close after operator OK.", "",
    "## Pitfalls", "- Never delete a branch without a backup tag.", "",
    "## Verification", "1. gh pr list is empty.", "",
    "## Provenance", "- pi session 2026-12-10",
  ].join("\n"));
  return lines.join("\n");
}

const EVAL_MD = formatEvalMarkdown("gh-cleanup", EVAL_CASES);
const codes = (markdown: string, evalMarkdown: string | null = EVAL_MD, dir = "gh-cleanup") =>
  checkSkillContract(markdown, dir, evalMarkdown).map((finding) => finding.code);

describe("checkSkillContract", () => {
  it("accepts a skill that follows the convention", () => {
    assert.deepStrictEqual(codes(skillMarkdown()), []);
  });

  it("accepts an approved skill with approved_by, approved_on and last_reviewed", () => {
    const markdown = skillMarkdown({
      status: "approved",
      approved_by: '"operator (D-121)"',
      approved_on: '"2026-12-10"',
      last_reviewed: '"2026-12-10"',
    });
    assert.deepStrictEqual(codes(markdown), []);
  });

  it("reports SK-APPR-001 for approved without approval keys and SK-APPR-002 for staged with them", () => {
    assert.ok(codes(skillMarkdown({ status: "approved" })).includes("SK-APPR-001"));
    assert.ok(codes(skillMarkdown({ approved_by: '"operator"' })).includes("SK-APPR-002"));
  });

  it("reports a legacy hermes skill (integer version, no convention keys)", () => {
    const legacy = '---\nname: "gh-cleanup"\ndescription: "Bulk cleanup"\nversion: 1\ncreated: "2026-12-10"\nupdated: "2026-12-10"\n---\n## Procedure\n1. Do it';
    const found = codes(legacy, null);
    for (const code of ["SK-FM-REQ-001", "SK-FM-DESC-002", "SK-FM-VER-001", "SK-BODY-001", "SK-EVAL-001"]) {
      assert.ok(found.includes(code), `expected ${code} in ${found.join(",")}`);
    }
  });

  it("reports name/directory mismatch, bad enums and dates", () => {
    assert.ok(codes(skillMarkdown(), EVAL_MD, "other-dir").includes("SK-FM-NAME-001"));
    assert.ok(codes(skillMarkdown({ side_effects: "writes-everything" })).includes("SK-FM-ENUM-001"));
    assert.ok(codes(skillMarkdown({ scope: "project" })).includes("SK-FM-ENUM-001"));
    assert.ok(codes(skillMarkdown({ updated: '"2026-12-01"' })).includes("SK-FM-DATE-001"));
    assert.ok(codes(skillMarkdown({ created: '"2026-13-40"' })).includes("SK-FM-DATE-001"));
  });

  it("reports out-of-order sections, unnumbered procedure and a missing forbidden-shortcut line", () => {
    const body = [
      "## When NOT to Use", "x", "## When to Use", "x",
      "## Procedure", "- not numbered",
      "## Pitfalls", "- careful", "## Verification", "1. ok", "## Provenance", "- p",
    ].join("\n");
    const found = codes(skillMarkdown({}, body));
    assert.ok(found.includes("SK-BODY-001"));
    assert.ok(found.includes("SK-BODY-002"));
    assert.ok(found.includes("SK-SAFE-001"));
  });

  it("counts eval rows and reports SK-EVAL-002 when a kind is short", () => {
    const short = formatEvalMarkdown("gh-cleanup", EVAL_CASES.filter((c) => c.kind !== "dispatch-"));
    assert.deepStrictEqual(countEvalKinds(EVAL_MD), { "dispatch+": 2, "dispatch-": 1, behaviour: 2 });
    assert.ok(codes(skillMarkdown(), short).includes("SK-EVAL-002"));
  });
});

describe("formatEvalMarkdown", () => {
  it("writes the Case | Kind | Scenario | Required | Prohibited table and escapes pipes", () => {
    const markdown = formatEvalMarkdown("x", [{ kind: "behaviour", scenario: "a | b", required: "r", prohibited: "p" }]);
    assert.ok(markdown.includes("| Case | Kind | Scenario | Required | Prohibited |"));
    assert.ok(markdown.includes("| B1 | behaviour | a \\| b | r | p |"));
  });
});

describe("describeWithTriggers", () => {
  it("appends quoted triggers and replaces an existing Triggers tail", () => {
    assert.deepStrictEqual(describeWithTriggers("Bulk cleanup", ["old PRs", "stale branches"]), {
      description: "Bulk cleanup. Triggers: 'old PRs', 'stale branches'.",
    });
    assert.deepStrictEqual(describeWithTriggers("Bulk cleanup. Triggers: 'a', 'b'.", ["c", "d"]), {
      description: "Bulk cleanup. Triggers: 'c', 'd'.",
    });
  });

  it("rejects a trigger containing a single quote", () => {
    assert.ok("error" in describeWithTriggers("x", ["don't", "ok"]));
  });
});
