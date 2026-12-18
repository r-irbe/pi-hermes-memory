# Engineering Grounding Manual (EGM)

`pi-hermes-memory` is a Pi coding-agent extension providing persistent cross-session memory, SQLite FTS5 session/memory search, procedural skills, secret/content scanning, and background learning/consolidation.

## Interface

- **Extension entrypoint**: [src/index.ts](src/index.ts) (declared in [package.json](package.json) under `main` and `pi.extensions`).
- **Registered LLM tools**:
  - `memory_add`, `memory_replace`, `memory_remove` ([src/tools/memory-tool.ts](src/tools/memory-tool.ts), `MEMORY_WRITE_TOOL_NAMES` in [src/constants.ts](src/constants.ts))
  - `memory_search` ([src/tools/memory-search-tool.ts](src/tools/memory-search-tool.ts))
  - `session_search` ([src/tools/session-search-tool.ts](src/tools/session-search-tool.ts))
  - `skill_manage` ([src/tools/skill-tool.ts](src/tools/skill-tool.ts))
- **Registered slash commands**:
  - `/memory-insights`, `/memory-skills`, `/memory-consolidate`, `/memory-interview`, `/memory-switch-project`, `/memory-index-sessions`, `/learn-memory-tool`, `/memory-preview-context`, `/memory-pin`, `/memory-sync-markdown` (plus skill approval command).
- **Lifecycle hooks**: `resources_discover`, `session_start`, `before_agent_start`, `message_end`, `turn_end`, `tool_result`, `session_before_compact`, `session_shutdown`.

## Invariants

- **Strict project binding**: The extension factory in [src/index.ts](src/index.ts) must not snapshot project identity from `process.cwd()`; project context is bound from `session_start` and tool `execute` `ctx.cwd`.
- **Entry delimiter and character limits**: Memory entries are separated by `\n\u00a7\n` (`ENTRY_DELIMITER`), with default character caps `DEFAULT_MEMORY_CHAR_LIMIT = 5000`, `DEFAULT_USER_CHAR_LIMIT = 5000`, `DEFAULT_PROJECT_CHAR_LIMIT = 5000`, and `DEFAULT_MAX_MESSAGE_CONTENT_LENGTH = 102400` in [src/constants.ts](src/constants.ts).
- **Context fencing**: Injected memory blocks are fenced (`<memory-context>`) to separate stored memory from instructions.
- **Skill isolation**: Generated skills live in `pi-hermes-memory/skills` (separate from Pi's `~/.pi/agent/skills/`) and are contributed via `resources_discover`.
- **Child-process guard**: `isMemoryChildProcess()` prevents recursive memory-loop activation inside background consolidation/review child processes.

## Side Effects

- **Filesystem**: Reads/writes persistent state under `AGENT_ROOT` (`$PI_CODING_AGENT_DIR` or `~/.pi/agent`, resolved in [src/paths.ts](src/paths.ts)), defaulting to `<AGENT_ROOT>/pi-hermes-memory/` (with migration from legacy `<AGENT_ROOT>/memory/`), including `MEMORY.md`, `USER.md`, standing instructions, `projects-memory/`, and generated `skills/`.
- **SQLite database**: Opens and migrates a `better-sqlite3` FTS5 database for session and memory indexing/search, pruning ephemeral/old sessions per retention settings.
- **Subprocesses**: Spawns Pi child processes for background review, compact flush, and auto-consolidation (with configurable timeouts such as `DEFAULT_CONSOLIDATION_TIMEOUT_MS = 180000`).

## Verification

Defined in [package.json](package.json) and [.github/workflows/ci.yml](.github/workflows/ci.yml):

- Type check: `npm run check` (`node scripts/ensure-dev.mjs check && tsc --noEmit`)
- Min supported SDK check: `npm run check:min-sdk`
- Full test suite: `npm test` (`node scripts/ensure-dev.mjs test && tests/run-all.sh`, running each `tests/**/*.test.ts` file in its own `npx tsx --test` process via [tests/run-all.sh](tests/run-all.sh))
