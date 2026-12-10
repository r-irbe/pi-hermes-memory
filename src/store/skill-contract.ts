/**
 * Skill contract — the r-irbe skills convention (ops `skills/CONVENTION.md`) as
 * TypeScript checks. `checkSkillContract` reports the same blocking `SK-*`
 * codes as ops `skills/validate_skills.py` so skill_manage can refuse a write
 * that the validator would reject. Warnings (SK-APPR-003, SK-BODY-003) are not
 * reported here.
 */

export const SKILL_SIDE_EFFECTS = ["read-only", "writes-local", "writes-remote", "destructive"] as const;
export type SkillSideEffects = (typeof SKILL_SIDE_EFFECTS)[number];

export const SKILL_EVAL_KINDS = ["dispatch+", "dispatch-", "behaviour"] as const;
export type SkillEvalKind = (typeof SKILL_EVAL_KINDS)[number];

export interface SkillEvalCase {
  kind: SkillEvalKind;
  scenario: string;
  required: string;
  prohibited: string;
}

/** Convention inputs skill_manage needs to write a skill that passes the validator. */
export interface SkillContractInput {
  sideEffects?: SkillSideEffects;
  /** Evidence pointers; written as the `provenance` block list. */
  provenance?: string[];
  /** Rows of `evals/eval.md`; replaces the whole file when given. */
  evalCases?: SkillEvalCase[];
}

export interface SkillContractFinding {
  code: string;
  message: string;
}

/** Body sections in the order the convention requires. */
export const SKILL_CONTRACT_SECTIONS = [
  "When to Use",
  "When NOT to Use",
  "Procedure",
  "Pitfalls",
  "Verification",
  "Provenance",
] as const;

const REQUIRED_KEYS = [
  "name", "description", "version", "status", "created", "updated",
  "scope", "origin", "side_effects", "provenance",
] as const;
const DATE_KEYS = ["created", "updated", "last_reviewed", "approved_on", "deprecated_after"] as const;
const ENUMS: Record<string, ReadonlySet<string>> = {
  status: new Set(["staged", "approved", "deprecated"]),
  side_effects: new Set(SKILL_SIDE_EFFECTS),
  tokens_tier: new Set(["hot", "warm", "cold"]),
};
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const SHORTCUT_RE = /\b(never|do not|don't|no force)\b/i;
export const MIN_EVAL_CASES: Record<SkillEvalKind, number> = { "dispatch+": 2, "dispatch-": 1, behaviour: 2 };

interface ContractFrontmatter {
  meta: Record<string, string | string[]>;
  quoted: Record<string, boolean>;
  body: string;
}

/** Flat YAML exactly as validate_skills.py reads it: `key: scalar` and `key:` + `  - item`. */
function parseContractFrontmatter(raw: string): ContractFrontmatter | null {
  const lines = raw.split("\n");
  if (lines.length === 0 || lines[0].trim() !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;

  const meta: Record<string, string | string[]> = {};
  const quoted: Record<string, boolean> = {};
  let current: string | null = null;
  for (const line of lines.slice(1, end)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && current !== null) {
      const existing = meta[current];
      if (!Array.isArray(existing)) return null;
      existing.push(item[1].trim().replace(/^["']+|["']+$/g, ""));
      continue;
    }
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!kv) return null;
    const key = kv[1];
    const value = kv[2].trim();
    current = key;
    if (value === "") {
      meta[key] = [];
      continue;
    }
    quoted[key] = value.length >= 2 && value[0] === value[value.length - 1] && (value[0] === '"' || value[0] === "'");
    meta[key] = quoted[key] ? value.slice(1, -1) : value;
  }
  return { meta, quoted, body: lines.slice(end + 1).join("\n") };
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** Count `| <case> | <kind> |` rows the way validate_skills.py does. */
export function countEvalKinds(evalMarkdown: string): Record<SkillEvalKind, number> {
  const counts: Record<SkillEvalKind, number> = { "dispatch+": 0, "dispatch-": 0, behaviour: 0 };
  for (const match of evalMarkdown.matchAll(/^\|[^|]*\|\s*(dispatch\+|dispatch-|behaviour)\s*\|/gm)) {
    counts[match[1] as SkillEvalKind]++;
  }
  return counts;
}

/**
 * Check a SKILL.md (and its evals/eval.md, or null when absent) against the
 * convention. `dirName` is the skill directory name, which must equal `name`.
 */
export function checkSkillContract(skillMarkdown: string, dirName: string, evalMarkdown: string | null): SkillContractFinding[] {
  const findings: SkillContractFinding[] = [];
  const add = (code: string, message: string) => findings.push({ code, message });

  const parsed = parseContractFrontmatter(skillMarkdown);
  if (!parsed) {
    add("SK-FM-001", "frontmatter missing or unparsable");
    return findings;
  }
  const { meta, quoted, body } = parsed;
  const scalar = (key: string): string | undefined => (typeof meta[key] === "string" ? meta[key] as string : undefined);

  for (const key of REQUIRED_KEYS) {
    const value = meta[key];
    if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) {
      add("SK-FM-REQ-001", `required key '${key}' missing`);
    }
  }

  const name = scalar("name") ?? "";
  if (!NAME_RE.test(name) || name.length > 64 || name !== dirName) {
    add("SK-FM-NAME-001", `name '${name}' must be kebab-case and match directory '${dirName}'`);
  }

  const description = scalar("description") ?? "";
  if (!description || description.length > 1024) {
    add("SK-FM-DESC-001", "description missing or over 1024 chars");
  } else {
    const idx = description.indexOf("Triggers:");
    const tail = idx >= 0 ? description.slice(idx + "Triggers:".length) : "";
    if (idx < 0 || (tail.match(/'[^']+'/g) ?? []).length < 2) {
      add("SK-FM-DESC-002", "description needs 'Triggers:' followed by >= 2 quoted phrases");
    }
  }

  if (meta.version !== undefined && (!quoted.version || !SEMVER_RE.test(String(meta.version)))) {
    add("SK-FM-VER-001", `version ${JSON.stringify(meta.version)} must be a quoted semver like "1.0.0"`);
  }

  for (const [key, allowed] of Object.entries(ENUMS)) {
    if (key in meta && !allowed.has(String(meta[key]))) {
      add("SK-FM-ENUM-001", `${key}=${JSON.stringify(meta[key])} not in ${[...allowed].sort().join("|")}`);
    }
  }
  const scope = meta.scope;
  if (scope !== undefined && !(scope === "global" || /^project:[\w.-]+$/.test(String(scope)))) {
    add("SK-FM-ENUM-001", `scope=${JSON.stringify(scope)} must be 'global' or 'project:<name>'`);
  }
  const origin = meta.origin;
  if (origin !== undefined && !(origin === "agent-lesson" || origin === "operator" || /^imported:\S+@[0-9a-f]{7,40}$/.test(String(origin)))) {
    add("SK-FM-ENUM-001", `origin=${JSON.stringify(origin)} must be agent-lesson|operator|imported:<url>@<sha>`);
  }

  for (const key of DATE_KEYS) {
    if (key in meta && !isIsoDate(String(meta[key]))) {
      add("SK-FM-DATE-001", `${key}=${JSON.stringify(meta[key])} is not an ISO date`);
    }
  }
  const created = scalar("created");
  const updated = scalar("updated");
  if (created && updated && isIsoDate(created) && isIsoDate(updated) && updated < created) {
    add("SK-FM-DATE-001", "updated is earlier than created");
  }

  const status = scalar("status");
  if (status === "approved") {
    for (const key of ["approved_by", "approved_on", "last_reviewed"]) {
      if (!meta[key]) add("SK-APPR-001", `approved skill missing '${key}'`);
    }
  }
  if (status === "staged" && (meta.approved_by || meta.approved_on)) {
    add("SK-APPR-002", "staged skill must not carry approved_by/approved_on");
  }
  if (status === "deprecated" && !meta.deprecated_after) {
    add("SK-DEP-001", "deprecated skill missing deprecated_after");
  }

  const headers = [...body.matchAll(/^## (.+?)\s*$/gm)].map((match) => match[1]);
  const positions = SKILL_CONTRACT_SECTIONS.map((section) => headers.indexOf(section));
  const missing = SKILL_CONTRACT_SECTIONS.filter((_, i) => positions[i] < 0);
  const present = positions.filter((p) => p >= 0);
  if (missing.length > 0 || present.some((p, i) => i > 0 && p < present[i - 1])) {
    add("SK-BODY-001", `sections must be ${SKILL_CONTRACT_SECTIONS.join(", ")} in order; missing: ${missing.join(", ") || "none"}`);
  }
  const procedure = body.match(/^## Procedure\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m);
  if (!procedure || !/^\s*1\.\s/m.test(procedure[1])) {
    add("SK-BODY-002", "## Procedure needs numbered steps");
  }

  const sideEffects = scalar("side_effects");
  if ((sideEffects === "writes-remote" || sideEffects === "destructive") && !SHORTCUT_RE.test(body)) {
    add("SK-SAFE-001", "writes-remote/destructive skill needs an explicit forbidden-shortcut line (never / do not / don't / no force)");
  }

  if ("provenance" in meta && !Array.isArray(meta.provenance)) {
    add("SK-PROV-001", "provenance must be a non-empty block list");
  }

  if (evalMarkdown === null) {
    add("SK-EVAL-001", "evals/eval.md missing");
  } else {
    const counts = countEvalKinds(evalMarkdown);
    if (SKILL_EVAL_KINDS.some((kind) => counts[kind] < MIN_EVAL_CASES[kind])) {
      add("SK-EVAL-002", `eval rows ${JSON.stringify(counts)}; need dispatch+>=2, dispatch->=1, behaviour>=2`);
    }
  }

  return findings;
}

export function formatContractFindings(findings: SkillContractFinding[]): string[] {
  return findings.map((finding) => `${finding.code}: ${finding.message}`);
}

function tableCell(value: string): string {
  return value.replace(/\r?\n+/g, " ").replace(/\|/g, "\\|").trim();
}

/** Render `evals/eval.md` in the convention's `Case | Kind | Scenario | Required | Prohibited` table. */
export function formatEvalMarkdown(slug: string, cases: SkillEvalCase[]): string {
  const counters: Record<SkillEvalKind, number> = { "dispatch+": 0, "dispatch-": 0, behaviour: 0 };
  const rows = cases.map((testCase) => {
    counters[testCase.kind]++;
    const prefix = testCase.kind === "behaviour" ? "B" : testCase.kind === "dispatch+" ? "D" : "N";
    const id = `${prefix}${counters[testCase.kind]}`;
    return `| ${id} | ${testCase.kind} | ${tableCell(testCase.scenario)} | ${tableCell(testCase.required)} | ${tableCell(testCase.prohibited)} |`;
  });
  return [
    `# ${slug} evaluation`,
    "",
    "Cases per skills/CONVENTION.md section 4. Give a fresh reviewer only the Scenario column; keep Required and Prohibited for adjudication.",
    "",
    "| Case | Kind | Scenario | Required | Prohibited |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

/**
 * Append `Triggers: 'a', 'b'.` to a description. Returns an error when a
 * trigger contains a single quote, because the validator counts `'...'` spans.
 */
export function describeWithTriggers(description: string, triggers: string[]): { description: string } | { error: string } {
  const cleaned = triggers.map((trigger) => trigger.trim()).filter(Boolean);
  if (cleaned.length === 0) return { description };
  const quoted = cleaned.find((trigger) => trigger.includes("'"));
  if (quoted) return { error: `Trigger ${JSON.stringify(quoted)} must not contain a single quote.` };
  const base = description.trim().replace(/\s*Triggers:.*$/s, "").replace(/[.\s]*$/, "");
  return { description: `${base}. Triggers: ${cleaned.map((trigger) => `'${trigger}'`).join(", ")}.` };
}
