/**
 * Skill manager tool — registers the LLM-callable `skill_manage` tool for procedural memory.
 * Complements the `memory` tool (declarative knowledge) with procedural knowledge.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { SkillStore } from "../store/skill-store.js";
import { SKILL_TOOL_DESCRIPTION } from "../constants.js";
import {
  SKILL_EVAL_KINDS,
  SKILL_SIDE_EFFECTS,
  describeWithTriggers,
  type SkillContractInput,
  type SkillEvalCase,
  type SkillSideEffects,
} from "../store/skill-contract.js";
import { createSharedToolResultRenderer } from "./shared-output-view.js";
import { skillResultView } from "./tool-result-views.js";

function normalizeTextList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function formatOrderedList(items: string[]): string {
  return items.map((item, index) => `${index + 1}. ${item}`).join("\n");
}

function formatBulletList(items: string[], fallback: string): string {
  if (items.length === 0) return `- ${fallback}`;
  return items.map((item) => `- ${item}`).join("\n");
}

function normalizeEvalCases(value: unknown): SkillEvalCase[] {
  if (!Array.isArray(value)) return [];
  const kinds = new Set<string>(SKILL_EVAL_KINDS);
  return value
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .filter((item) => typeof item.kind === "string" && kinds.has(item.kind))
    .map((item) => ({
      kind: item.kind as SkillEvalCase["kind"],
      scenario: typeof item.scenario === "string" ? item.scenario.trim() : "",
      required: typeof item.required === "string" ? item.required.trim() : "",
      prohibited: typeof item.prohibited === "string" ? item.prohibited.trim() : "",
    }))
    .filter((item) => item.scenario && item.required && item.prohibited);
}

/** Section order follows the skills convention (When to Use ... Provenance). */
function buildStructuredSkillBody(
  whenToUse: string,
  whenNotToUse: string,
  procedureSteps: string[],
  pitfalls: string[],
  verificationSteps: string[],
  provenance: string[],
): string {
  return [
    "## When to Use",
    whenToUse,
    "",
    ...(whenNotToUse ? ["## When NOT to Use", whenNotToUse, ""] : []),
    "## Procedure",
    formatOrderedList(procedureSteps),
    "",
    "## Pitfalls",
    formatBulletList(pitfalls, "No notable pitfalls recorded yet."),
    "",
    "## Verification",
    formatOrderedList(verificationSteps),
    ...(provenance.length > 0 ? ["", "## Provenance", formatBulletList(provenance, "")] : []),
  ].join("\n");
}

const SKILL_ID_PARAM = Type.String({
  description: "Stable skill id for view/patch/update/delete. e.g., 'global:debug-typescript-errors' or 'project:my-repo:release-app'. Legacy alias 'edit' also accepts this field.",
});

const SKILL_TOOL_PARAMETERS = Type.Object({
  action: StringEnum(["create", "view", "patch", "update", "edit", "delete"] as const, {
    description: "The skill action to perform.",
  }),
  name: Type.Optional(Type.String({
    description: "Skill name for create. e.g., 'debug-typescript-errors'.",
  })),
  skill_id: Type.Optional(SKILL_ID_PARAM),
  description: Type.Optional(Type.String({
    description: "Discovery-only summary of what the skill does and when to use it. Include the trigger signals a user would actually type (error strings, symptoms, phrasings) — Pi indexes skills by this field alone. Required for create; optional for update/edit; max 1024 chars.",
  })),
  scope: Type.Optional(StringEnum(["global", "project"] as const, {
    description: "Required for create. Use 'global' for portable procedures and 'project' for repo-specific workflows.",
  })),
  section: Type.Optional(Type.String({
    description: "Required for patch. Section header to patch. e.g., 'Procedure', 'Pitfalls', 'Verification', 'When to Use'.",
  })),
  content: Type.Optional(Type.String({
    description: "Raw markdown body for create/update/edit, or Markdown section body for patch. Prefer structured fields over free-form content when possible. For patch, JSON arrays are auto-coerced for list sections; JSON objects are rejected.",
  })),
  when_to_use: Type.Optional(Type.String({
    description: "Structured create/update/edit field, or structured patch body when section is 'When to Use'. Renders into the skill body only — it does not participate in Pi's skill index, so discoverable trigger signals belong in 'description'.",
  })),
  procedure_steps: Type.Optional(Type.Array(Type.String(), {
    description: "Structured create/update/edit field, or structured patch body when section is 'Procedure'. Ordered concrete steps.",
  })),
  pitfalls: Type.Optional(Type.Array(Type.String(), {
    description: "Structured create/update/edit field, or structured patch body when section is 'Pitfalls'.",
  })),
  verification_steps: Type.Optional(Type.Array(Type.String(), {
    description: "Structured create/update/edit field, or structured patch body when section is 'Verification'.",
  })),
  when_not_to_use: Type.Optional(Type.String({
    description: "Structured create/update/edit field, or structured patch body when section is 'When NOT to Use'. Near-miss situations and what to use instead. Required for create.",
  })),
  triggers: Type.Optional(Type.Array(Type.String(), {
    description: "Two or more phrases a user would type; appended to description as \"Triggers: '...'\". Required for create unless description already has them. No single quotes inside a phrase.",
  })),
  side_effects: Type.Optional(StringEnum(SKILL_SIDE_EFFECTS, {
    description: "Required for create: what following the skill does — read-only, writes-local, writes-remote, or destructive.",
  })),
  provenance: Type.Optional(Type.Array(Type.String(), {
    description: "Required for create: evidence pointers (session, commit, decision id) plus a 'maturity: observed-once|repeated|reviewed' item. Written to frontmatter and the ## Provenance section; on patch with section 'Provenance' it replaces that section.",
  })),
  eval_cases: Type.Optional(Type.Array(Type.Object({
    kind: StringEnum(SKILL_EVAL_KINDS, {
      description: "dispatch+ = prompt that must select the skill; dispatch- = near-miss that must not; behaviour = situation with a required action.",
    }),
    scenario: Type.String({ description: "The prompt or situation a fresh reviewer sees." }),
    required: Type.String({ description: "Behaviour that must happen." }),
    prohibited: Type.String({ description: "Inference or shortcut that must not happen." }),
  }), {
    description: "Required for create; replaces evals/eval.md on update. At least 2 dispatch+, 1 dispatch- and 2 behaviour cases.",
  })),
}, { additionalProperties: false });

export const SKILL_MANAGE_TOOL_NAME = "skill_manage";

export function registerSkillTool(pi: ExtensionAPI, store: SkillStore): void {
  pi.registerTool({
    name: SKILL_MANAGE_TOOL_NAME,
    label: "Skill Manager",
    description: SKILL_TOOL_DESCRIPTION,
    promptSnippet: "Create, inspect, and update reusable procedures and patterns",
    promptGuidelines: [
      "Use the skill_manage tool after completing complex tasks that required trial and error or multiple tool calls.",
      "Use 'create' to save a new reusable procedure, 'patch' to update a section of an existing skill by skill_id, and 'update' for a full rewrite.",
      "Scope is required on create: choose scope='global' for transferable procedures and scope='project' when the workflow depends on this repo's paths, scripts, conventions, or deploy steps.",
      "Prefer structured fields for create/update/patch: when_to_use, when_not_to_use, procedure_steps, pitfalls, and verification_steps. The tool renders valid SKILL.md sections for you. Put the trigger signals a user would type in 'description' and 'triggers' — Pi indexes skills by description alone.",
      "Create also requires triggers, side_effects, provenance and eval_cases (skills convention). New and edited skills are written as status: staged; only the operator approves them.",
      "For patch, pass section plus the matching structured field (e.g. section='Procedure' with procedure_steps). Avoid free-form content that is a JSON array/object string.",
      "Prefer 'update' for multi-section rewrites when patch content would be large or format-unstable.",
      "Use 'view' before patching or updating when you need to inspect an existing skill.",
      "Do NOT use skills for temporary task state — only for durable, reusable procedures.",
    ],
    renderResult: createSharedToolResultRenderer(skillResultView),
    parameters: SKILL_TOOL_PARAMETERS,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const skillParams = params as {
        action: "create" | "view" | "patch" | "update" | "edit" | "delete";
        name?: string;
        skill_id?: string;
        description?: string;
        scope?: "global" | "project";
        section?: string;
        content?: string;
        when_to_use?: string;
        procedure_steps?: unknown;
        pitfalls?: unknown;
        verification_steps?: unknown;
        when_not_to_use?: string;
        triggers?: unknown;
        side_effects?: SkillSideEffects;
        provenance?: unknown;
        eval_cases?: unknown;
      };
      const {
        action,
        name,
        skill_id,
        description,
        scope,
        section,
        content,
        when_to_use,
        procedure_steps,
        pitfalls,
        verification_steps,
        when_not_to_use,
        triggers,
        side_effects,
        provenance,
        eval_cases,
      } = skillParams;

      const whenToUse = typeof when_to_use === "string" ? when_to_use.trim() : "";
      const procedureSteps = normalizeTextList(procedure_steps);
      const pitfallItems = normalizeTextList(pitfalls);
      const verificationSteps = normalizeTextList(verification_steps);
      const whenNotToUse = typeof when_not_to_use === "string" ? when_not_to_use.trim() : "";
      const triggerItems = normalizeTextList(triggers);
      const provenanceItems = normalizeTextList(provenance);
      const evalCases = normalizeEvalCases(eval_cases);
      const hasStructuredBody = Boolean(whenToUse) || procedureSteps.length > 0 || pitfallItems.length > 0 || verificationSteps.length > 0;
      const contractInput: SkillContractInput = {
        ...(side_effects ? { sideEffects: side_effects } : {}),
        ...(provenanceItems.length > 0 ? { provenance: provenanceItems } : {}),
        ...(evalCases.length > 0 ? { evalCases } : {}),
      };
      const hasContractInput = Object.keys(contractInput).length > 0;
      const fail = (error: string) => ({
        content: [{ type: "text" as const, text: JSON.stringify({ success: false, error }) }],
        details: {},
      });

      const buildBodyOrError = () => {
        if (content?.trim()) return { body: content.trim() };
        if (!hasStructuredBody) {
          return {
            error: "Either content or structured fields are required. Prefer when_to_use, procedure_steps, pitfalls, and verification_steps for create/update.",
          };
        }
        if (!whenToUse) {
          return { error: "when_to_use is required when content is omitted." };
        }
        if (procedureSteps.length === 0) {
          return { error: "procedure_steps is required when content is omitted." };
        }
        if (verificationSteps.length === 0) {
          return { error: "verification_steps is required when content is omitted." };
        }
        return {
          body: buildStructuredSkillBody(whenToUse, whenNotToUse, procedureSteps, pitfallItems, verificationSteps, provenanceItems),
        };
      };

      let result;
      switch (action) {
        case "create":
          if (!name) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: "name is required for 'create' action." }) }],
              details: {},
            };
          }
          if (!description) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: "description is required for 'create' action." }) }],
              details: {},
            };
          }
          const createBodyResult = buildBodyOrError();
          if (!createBodyResult.body) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: createBodyResult.error }) }],
              details: {},
            };
          }
          if (!scope) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: "scope is required for 'create' action. Use 'global' or 'project'." }) }],
              details: {},
            };
          }
          if (!side_effects) return fail("side_effects is required for 'create' action: read-only, writes-local, writes-remote, or destructive.");
          if (provenanceItems.length === 0) return fail("provenance is required for 'create' action: evidence pointers plus a 'maturity: ...' item.");
          if (evalCases.length === 0) return fail("eval_cases is required for 'create' action: at least 2 dispatch+, 1 dispatch- and 2 behaviour cases.");
          const createDescription = describeWithTriggers(description, triggerItems);
          if ("error" in createDescription) return fail(createDescription.error);
          result = await store.create(name, createDescription.description, createBodyResult.body, scope, contractInput);
          break;

        case "view":
          if (!skill_id) {
            const index = await store.loadIndex();
            return {
              content: [{ type: "text", text: JSON.stringify({ success: true, skills: index }) }],
              details: { skills: index },
            };
          }
          const doc = await store.loadSkill(skill_id);
          if (!doc) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: `Skill '${skill_id}' not found.` }) }],
              details: {},
            };
          }
          result = { success: true, ...doc };
          break;

        case "patch": {
          if (!skill_id) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: "skill_id is required for 'patch' action." }) }],
              details: {},
            };
          }
          if (!section) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: "section is required for 'patch' action." }) }],
              details: {},
            };
          }

          const sectionKey = section.replace(/^#+\s*/, "").trim().toLowerCase();
          let patchContent = content?.trim() ?? "";

          // Prefer structured fields matching the target section so the LLM
          // does not have to invent Markdown list formatting.
          if (sectionKey === "procedure" && procedureSteps.length > 0) {
            patchContent = formatOrderedList(procedureSteps);
          } else if (sectionKey === "pitfalls" && pitfallItems.length > 0) {
            patchContent = formatBulletList(pitfallItems, "No notable pitfalls recorded yet.");
          } else if (sectionKey === "verification" && verificationSteps.length > 0) {
            patchContent = formatOrderedList(verificationSteps);
          } else if ((sectionKey === "when to use" || sectionKey === "when_to_use") && whenToUse) {
            patchContent = whenToUse;
          } else if ((sectionKey === "when not to use" || sectionKey === "when_not_to_use") && whenNotToUse) {
            patchContent = whenNotToUse;
          } else if (sectionKey === "provenance" && provenanceItems.length > 0) {
            patchContent = formatBulletList(provenanceItems, "");
          } else if (!patchContent && hasStructuredBody) {
            // Allow a single structured field even if section name is non-standard.
            if (procedureSteps.length > 0 && pitfallItems.length === 0 && verificationSteps.length === 0 && !whenToUse) {
              patchContent = formatOrderedList(procedureSteps);
            } else if (pitfallItems.length > 0 && procedureSteps.length === 0 && verificationSteps.length === 0 && !whenToUse) {
              patchContent = formatBulletList(pitfallItems, "No notable pitfalls recorded yet.");
            } else if (verificationSteps.length > 0 && procedureSteps.length === 0 && pitfallItems.length === 0 && !whenToUse) {
              patchContent = formatOrderedList(verificationSteps);
            } else if (whenToUse && procedureSteps.length === 0 && pitfallItems.length === 0 && verificationSteps.length === 0) {
              patchContent = whenToUse;
            } else {
              return {
                content: [{
                  type: "text",
                  text: JSON.stringify({
                    success: false,
                    error: "For patch, provide content or exactly one structured field matching the target section (procedure_steps, pitfalls, verification_steps, or when_to_use). Use update for multi-section rewrites.",
                  }),
                }],
                details: {},
              };
            }
          }

          if (!patchContent) {
            return {
              content: [{
                type: "text",
                text: JSON.stringify({
                  success: false,
                  error: "content or a matching structured field is required for 'patch' action. Prefer procedure_steps/pitfalls/verification_steps/when_to_use.",
                }),
              }],
              details: {},
            };
          }

          result = await store.patch(
            skill_id,
            section,
            patchContent,
            sectionKey === "provenance" && provenanceItems.length > 0 ? provenanceItems : undefined,
          );
          break;
        }

        case "update":
        case "edit": {
          const updateActionLabel = action === "edit" ? "edit" : "update";
          if (!skill_id) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: `skill_id is required for '${updateActionLabel}' action.` }) }],
              details: {},
            };
          }
          const updateBodyResult = buildBodyOrError();
          let nextDescription = description?.trim() || "";
          if (triggerItems.length > 0) {
            const base = nextDescription || (await store.loadSkill(skill_id))?.description || "";
            const withTriggers = describeWithTriggers(base, triggerItems);
            if ("error" in withTriggers) return fail(withTriggers.error);
            nextDescription = withTriggers.description;
          }
          const nextBody = updateBodyResult.body ?? content?.trim() ?? "";
          if (!nextDescription && !nextBody && !hasContractInput) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: `Provide description, content, or structured fields for '${updateActionLabel}'.` }) }],
              details: {},
            };
          }
          if (hasStructuredBody && !updateBodyResult.body) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: updateBodyResult.error }) }],
              details: {},
            };
          }
          result = await store.edit(skill_id, nextDescription, nextBody, hasContractInput ? contractInput : undefined);
          break;
        }

        case "delete":
          if (!skill_id) {
            return {
              content: [{ type: "text", text: JSON.stringify({ success: false, error: "skill_id is required for 'delete' action." }) }],
              details: {},
            };
          }
          result = await store.delete(skill_id);
          break;

        default:
          result = {
            success: false,
            error: `Unknown action '${action}'. Use: create, view, patch, update, delete`,
          };
      }

      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  });
}
