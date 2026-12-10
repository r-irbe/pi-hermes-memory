import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  bumpSemver,
  formatFrontmatter,
  parseFrontmatter,
  setFrontmatterList,
  setFrontmatterScalar,
  toSemver,
} from "../../src/store/skill-utils.js";

describe("formatFrontmatter", () => {
  it("quotes string fields safely for YAML", () => {
    const raw = formatFrontmatter({
      name: "audit-agents-md",
      displayName: "Audit AGENTS.md",
      description: "Audit and restructure AGENTS.md files: remove cross-references between sections",
      version: 1,
      created: "2026-05-18",
      updated: "2026-05-18",
      body: "# Steps\n1. Do thing",
    });

    assert.ok(raw.includes('name: "audit-agents-md"'));
    assert.ok(raw.includes('description: "Audit and restructure AGENTS.md files: remove cross-references between sections"'));
    assert.ok(raw.includes('display_name: "Audit AGENTS.md"'));
  });
});

describe("parseFrontmatter / formatFrontmatter (skills convention)", () => {
  const CONVENTION_SKILL = [
    "---",
    'name: "quiet-window-benchmarks"',
    "description: \"Benchmarks. Triggers: 'noisy benchmarks', 'server is busy'.\"",
    'version: "1.2.3"',
    "status: approved",
    'created: "2026-12-10"',
    'updated: "2026-12-10"',
    'last_reviewed: "2026-12-10"',
    'approved_by: "operator (D-121)"',
    'approved_on: "2026-12-10"',
    "scope: global",
    "side_effects: writes-remote",
    "provenance:",
    '  - "pi session 2026-12-10: a: b"',
    '  - "maturity: repeated"',
    "---",
    "## When to Use",
    "x",
  ].join("\n");

  it("keeps unmanaged keys and block lists verbatim and reads approval fields", () => {
    const parsed = parseFrontmatter(CONVENTION_SKILL);
    assert.strictEqual(parsed.meta.status, "approved");
    assert.strictEqual(parsed.meta.approved_by, "operator (D-121)");
    assert.deepStrictEqual(parsed.extraFrontmatter, [
      'last_reviewed: "2026-12-10"',
      "scope: global",
      "side_effects: writes-remote",
      "provenance:",
      '  - "pi session 2026-12-10: a: b"',
      '  - "maturity: repeated"',
    ]);
    assert.strictEqual(parsed.meta["  - \"pi session 2026-12-10"], undefined);
  });

  it("round-trips an approved skill and drops approved_* when written as staged", () => {
    const parsed = parseFrontmatter(CONVENTION_SKILL);
    const base = {
      name: parsed.meta.name,
      description: parsed.meta.description,
      version: parsed.meta.version,
      created: parsed.meta.created,
      updated: parsed.meta.updated,
      body: parsed.body,
      extraFrontmatter: parsed.extraFrontmatter,
    };
    const approved = formatFrontmatter({ ...base, status: "approved", approvedBy: "operator (D-121)", approvedOn: "2026-12-10" });
    assert.ok(approved.includes('version: "1.2.3"'));
    assert.ok(approved.includes('approved_by: "operator (D-121)"'));
    assert.ok(approved.includes('  - "maturity: repeated"'));

    const staged = formatFrontmatter({ ...base, status: "staged", approvedBy: "operator (D-121)", approvedOn: "2026-12-10" });
    assert.ok(staged.includes("status: staged"));
    assert.ok(!staged.includes("approved_by"));
    assert.ok(!staged.includes("approved_on"));
  });

  it("reads a legacy integer version and writes quoted semver", () => {
    assert.strictEqual(toSemver("1"), "1.0.0");
    assert.strictEqual(toSemver(undefined), "1.0.0");
    assert.strictEqual(bumpSemver("1", "patch"), "1.0.1");
    assert.strictEqual(bumpSemver("1.0.1", "minor"), "1.1.0");
  });
});

describe("setFrontmatterScalar / setFrontmatterList", () => {
  it("replaces a key with its continuation lines or appends it", () => {
    const lines = ["scope: global", "provenance:", '  - "old"', "origin: agent-lesson"];
    assert.deepStrictEqual(setFrontmatterList(lines, "provenance", ["new"]), ["scope: global", "provenance:", '  - "new"', "origin: agent-lesson"]);
    assert.deepStrictEqual(setFrontmatterScalar(lines, "side_effects", "read-only"), [...lines, "side_effects: read-only"]);
    assert.deepStrictEqual(setFrontmatterScalar(["last_reviewed: \"2026-01-01\""], "last_reviewed", "2026-12-10", true), ['last_reviewed: "2026-12-10"']);
  });
});
