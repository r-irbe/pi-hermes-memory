import * as fs from "node:fs/promises";
import type { SkillDocument, SkillScope } from "../types.js";

export interface ParsedSkillFile {
  meta: Record<string, string>;
  body: string;
  /** Raw frontmatter lines for keys skill_manage does not own (skills/CONVENTION.md), kept verbatim. */
  extraFrontmatter: string[];
}

/** Keys skill_manage rewrites; every other key (scope, origin, side_effects, provenance, ...) passes through. */
const MANAGED_FRONTMATTER_KEYS = new Set([
  "name", "display_name", "description", "version", "created", "updated",
  "status", "approved_by", "approved_on",
]);

export type SkillStatus = "staged" | "approved" | "deprecated";

/** Legacy integer versions (`version: 1`) become `"1.0.0"` (pre-contract remediation). */
export function toSemver(value: string | number | undefined): string {
  const raw = String(value ?? "1").trim();
  if (/^\d+\.\d+\.\d+$/.test(raw)) return raw;
  const major = Number.parseInt(raw, 10);
  return `${Number.isFinite(major) && major > 0 ? major : 1}.0.0`;
}

export function bumpSemver(value: string, level: "minor" | "patch"): string {
  const [major, minor, patch] = toSemver(value).split(".").map(Number);
  return level === "minor" ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

function parseScalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      // fall through to raw trimmed
    }
  }
  return trimmed;
}

export function parseFrontmatter(raw: string): ParsedSkillFile {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw.trim(), extraFrontmatter: [] };

  const meta: Record<string, string> = {};
  const extraFrontmatter: string[] = [];
  let currentKeyIsExtra = false;
  for (const line of match[1].split("\n")) {
    if (/^\s/.test(line)) {
      // Continuation (block-list item) of the previous key.
      if (currentKeyIsExtra) extraFrontmatter.push(line);
      continue;
    }
    const idx = line.indexOf(":");
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      meta[key] = parseScalar(line.slice(idx + 1));
      currentKeyIsExtra = !MANAGED_FRONTMATTER_KEYS.has(key);
      if (currentKeyIsExtra) extraFrontmatter.push(line);
    }
  }

  return { meta, body: match[2].trim(), extraFrontmatter };
}

function yamlDoubleQuoted(value: string): string {
  return JSON.stringify(value);
}

/** Line range of `key` (its line plus indented continuation lines) in raw frontmatter lines. */
function frontmatterKeyRange(lines: string[], key: string): [number, number] | null {
  const start = lines.findIndex((line) => line.startsWith(`${key}:`));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && /^\s/.test(lines[end])) end++;
  return [start, end];
}

function replaceFrontmatterKey(lines: string[], key: string, replacement: string[]): string[] {
  const range = frontmatterKeyRange(lines, key);
  if (!range) return [...lines, ...replacement];
  return [...lines.slice(0, range[0]), ...replacement, ...lines.slice(range[1])];
}

/** Set an unmanaged scalar key (e.g. side_effects, last_reviewed) in raw frontmatter lines. */
export function setFrontmatterScalar(lines: string[], key: string, value: string, quoted = false): string[] {
  return replaceFrontmatterKey(lines, key, [`${key}: ${quoted ? yamlDoubleQuoted(value) : value}`]);
}

/** Set an unmanaged block-list key (e.g. provenance) in raw frontmatter lines. */
export function setFrontmatterList(lines: string[], key: string, items: string[]): string[] {
  return replaceFrontmatterKey(lines, key, [`${key}:`, ...items.map((item) => `  - ${yamlDoubleQuoted(item)}`)]);
}

export function formatFrontmatter(
  doc: Pick<SkillDocument, "name" | "displayName" | "description" | "created" | "updated" | "body">
    & { version: string | number; status?: SkillStatus; approvedBy?: string; approvedOn?: string; extraFrontmatter?: string[] },
): string {
  const lines = [
    "---",
    `name: ${yamlDoubleQuoted(doc.name)}`,
    `description: ${yamlDoubleQuoted(doc.description)}`,
    `version: ${yamlDoubleQuoted(toSemver(doc.version))}`,
    `status: ${doc.status ?? "staged"}`,
    `created: ${yamlDoubleQuoted(doc.created)}`,
    `updated: ${yamlDoubleQuoted(doc.updated)}`,
  ];

  if (doc.displayName && doc.displayName.trim() && doc.displayName.trim() !== doc.name) {
    lines.push(`display_name: ${yamlDoubleQuoted(doc.displayName.trim())}`);
  }
  // Only an operator promotion (not skill_manage) produces approved_*; agent writes pass status "staged".
  if (doc.status === "approved" && doc.approvedBy && doc.approvedOn) {
    lines.push(`approved_by: ${yamlDoubleQuoted(doc.approvedBy)}`, `approved_on: ${yamlDoubleQuoted(doc.approvedOn)}`);
  }
  lines.push(...(doc.extraFrontmatter ?? []));

  lines.push("---", doc.body);
  return lines.join("\n");
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .replace(/--+/g, "-")
    .slice(0, 64);
}

export function today(): string {
  return new Date().toISOString().split("T")[0];
}

const SKILL_SIMILARITY_STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "in", "into", "is", "it",
  "of", "on", "or", "that", "the", "this", "to", "use", "using", "with", "workflow", "procedure", "step",
  "steps", "guide", "skill", "skills", "repo", "project",
]);

export function tokenizeForSimilarity(input: string): string[] {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !SKILL_SIMILARITY_STOP_WORDS.has(token));
}

export function jaccardSimilarity(a: string[], b: string[]): number {
  const aSet = new Set(a);
  const bSet = new Set(b);
  if (aSet.size === 0 || bSet.size === 0) return 0;

  let intersection = 0;
  for (const token of aSet) {
    if (bSet.has(token)) intersection++;
  }

  const union = new Set([...aSet, ...bSet]).size;
  return union === 0 ? 0 : intersection / union;
}

export function buildSkillId(scope: SkillScope, slug: string, projectName?: string | null): string {
  return scope === "project" ? `project:${projectName ?? ""}:${slug}` : `global:${slug}`;
}

export function parseSkillId(skillId: string): { scope: SkillScope; projectName?: string; slug: string } | null {
  if (skillId.startsWith("global:")) {
    return { scope: "global", slug: skillId.slice("global:".length) };
  }

  if (skillId.startsWith("project:")) {
    const rest = skillId.slice("project:".length);
    const idx = rest.indexOf(":");
    if (idx <= 0 || idx === rest.length - 1) return null;
    return {
      scope: "project",
      projectName: rest.slice(0, idx),
      slug: rest.slice(idx + 1),
    };
  }

  return null;
}

export async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
