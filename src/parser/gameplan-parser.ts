import { readFile } from "node:fs/promises";
import type { Agent, GamePlan, PauseDirective, Run } from "./types.js";
import { log } from "../utils/logger.js";

/**
 * Parse a GAMEPLAN.md markdown string into a structured GamePlan object.
 *
 * Handles format variations across different gameplan files:
 * - Runs starting at 0 or 1
 * - Optional "Parallel with" metadata on runs
 * - Merge agents with varying header formats (N.M or N.digit)
 * - Prompts inside <details> blocks with triple or quadruple backtick fences
 * - Agents with or without full metadata blockquotes
 * - Pause directives with [PLACEHOLDER] patterns
 */
export function parseGameplan(markdown: string): GamePlan {
  const title = parseTitle(markdown);
  const generated = parseGenerated(markdown);
  const overview = parseOverview(markdown);
  const dependencyGraph = parseDependencyGraph(markdown);
  const runs = parseRuns(markdown);
  const postCompletionChecklist = parsePostCompletionChecklist(markdown);

  return {
    title,
    generated,
    overview,
    dependencyGraph,
    runs,
    postCompletionChecklist,
  };
}

/**
 * Read a GAMEPLAN.md file from disk and parse it.
 */
export async function parseGameplanFile(filePath: string): Promise<GamePlan> {
  const content = await readFile(filePath, "utf-8");
  return parseGameplan(content);
}

// ---------------------------------------------------------------------------
// Title
// ---------------------------------------------------------------------------

function parseTitle(markdown: string): string {
  const match = markdown.match(/^#\s+Gameplan:\s*(.+)$/m);
  return match ? match[1].trim() : "";
}

// ---------------------------------------------------------------------------
// Generated date
// ---------------------------------------------------------------------------

function parseGenerated(markdown: string): string {
  const match = markdown.match(/^Generated:\s*(.+)$/m);
  return match ? match[1].trim() : "";
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function parseOverview(markdown: string): GamePlan["overview"] {
  const overviewSection = extractSection(markdown, "## Overview");

  const totalRuns = extractBoldValue(overviewSection, "Total runs");
  const totalAgents = extractBoldValue(overviewSection, "Total agents");
  const estimatedParallelism = extractBoldValue(
    overviewSection,
    "Estimated parallelism",
  );
  const keyDependencies = extractBoldValue(overviewSection, "Key dependencies");

  return {
    totalRuns: parseLeadingInt(totalRuns),
    totalAgents: parseLeadingInt(totalAgents),
    estimatedParallelism,
    keyDependencies,
  };
}

// ---------------------------------------------------------------------------
// Dependency Graph
// ---------------------------------------------------------------------------

function parseDependencyGraph(markdown: string): string {
  const section = extractSection(markdown, "## Dependency Graph");
  // Extract the content inside a code fence, or the whole section if no fence
  const fenceMatch = section.match(/```[\s\S]*?\n([\s\S]*?)```/);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  // Strip the heading itself and return the rest
  return section.replace(/^##\s+Dependency Graph\s*\n/, "").trim();
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

function parseRuns(markdown: string): Run[] {
  // Split on run headers: ## Run N: Title
  const runHeaderPattern = /^## Run (\d+):\s*(.+)$/gm;
  const runHeaders: { index: number; number: number; title: string }[] = [];

  let match: RegExpExecArray | null;
  while ((match = runHeaderPattern.exec(markdown)) !== null) {
    runHeaders.push({
      index: match.index,
      number: parseInt(match[1], 10),
      title: match[2].trim(),
    });
  }

  const runs: Run[] = [];

  for (let i = 0; i < runHeaders.length; i++) {
    const header = runHeaders[i];
    const start = header.index;
    const end =
      i + 1 < runHeaders.length ? runHeaders[i + 1].index : markdown.length;
    const runBlock = markdown.slice(start, end);

    const run = parseRunBlock(runBlock, header.number, header.title);
    if (run !== null) {
      runs.push(run);
    }
  }

  return runs;
}

function parseRunBlock(block: string, number: number, title: string): Run | null {
  try {
    // Extract run-level metadata from blockquotes at the top
    const prerequisite = extractBlockquoteBold(block, "Prerequisite") || "None";
    const agentCountStr = extractBlockquoteBold(block, "Agents") || "1";
    const worktreeStr = extractBlockquoteBold(block, "Worktrees") || "";
    const whyParallelRaw =
      extractBlockquoteBold(block, "Why parallel") ||
      extractBlockquoteBold(block, "Why single agent") ||
      extractBlockquoteBold(block, "Why single") ||
      extractBlockquoteBold(block, "Why sequential") ||
      undefined;
    const parallelWithStr = extractBlockquoteBold(block, "Parallel with") || "";

    const agentCount = parseLeadingInt(agentCountStr) || 1;
    const useWorktrees = /^yes/i.test(worktreeStr.trim());
    const parallelWith = parallelWithStr
      ? parseRunReference(parallelWithStr)
      : undefined;

    // Parse agents
    const agents = parseAgents(block, number);

    // Parse merge agent
    const mergeAgent = parseMergeAgent(block, number);

    // Parse pause directive
    const pause = parsePauseDirective(block);

    return {
      number,
      title,
      prerequisite,
      ...(parallelWith !== undefined ? { parallelWith } : {}),
      agentCount,
      useWorktrees,
      ...(whyParallelRaw ? { whyParallel: whyParallelRaw } : {}),
      agents,
      ...(mergeAgent ? { mergeAgent } : {}),
      ...(pause ? { pause } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error(`Failed to parse Run ${number}: ${message}. Skipping this run.`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

function parseAgents(runBlock: string, runNumber: number): Agent[] {
  // Match agent headers: ### Agent N.M: Title
  // Must NOT match merge agents
  const agentPattern =
    /^### Agent (\d+)\.(\d+):\s*(.+)$/gm;
  const agentHeaders: {
    index: number;
    runNum: number;
    agentNum: number;
    name: string;
  }[] = [];

  let match: RegExpExecArray | null;
  while ((match = agentPattern.exec(runBlock)) !== null) {
    agentHeaders.push({
      index: match.index,
      runNum: parseInt(match[1], 10),
      agentNum: parseInt(match[2], 10),
      name: match[3].trim(),
    });
  }

  // Find all subsection boundaries (### headers) for slicing
  const subsectionBoundaries = findSubsectionBoundaries(runBlock);

  const agents: Agent[] = [];

  for (const header of agentHeaders) {
    const agentBlock = extractSubsectionBlock(
      runBlock,
      header.index,
      subsectionBoundaries,
    );
    agents.push(parseAgentBlock(agentBlock, header, false));
  }

  return agents;
}

function parseMergeAgent(runBlock: string, runNumber: number): Agent | undefined {
  // Match merge agent headers:
  //   ### Merge Agent N.M: Title
  //   ### Merge Agent N.digit: Title
  const mergePattern = /^### Merge Agent (\d+)\.(\w+):\s*(.+)$/gm;
  const match = mergePattern.exec(runBlock);
  if (!match) return undefined;

  const subsectionBoundaries = findSubsectionBoundaries(runBlock);
  const agentBlock = extractSubsectionBlock(
    runBlock,
    match.index,
    subsectionBoundaries,
  );

  const header = {
    index: match.index,
    runNum: parseInt(match[1], 10),
    agentNum: 0, // M or other identifier
    name: match[3].trim(),
  };

  return parseAgentBlock(agentBlock, header, true);
}

function parseAgentBlock(
  block: string,
  header: { runNum: number; agentNum: number; name: string },
  isMergeAgent: boolean,
): Agent {
  const id = isMergeAgent
    ? `${header.runNum}.M`
    : `${header.runNum}.${header.agentNum}`;

  const service = extractBlockquoteBold(block, "Service") || "";
  const keyFilesStr = extractBlockquoteBold(block, "Key files") || "";
  const worktreeBranchRaw =
    extractBlockquoteBold(block, "Worktree branch") || "";
  const useTeamStr = extractBlockquoteBold(block, "Use /team") || "";

  const keyFiles = parseKeyFiles(keyFilesStr);
  const worktreeBranch = parseWorktreeBranch(worktreeBranchRaw);
  const useTeam = /^yes/i.test(useTeamStr.trim());
  const prompt = extractPrompt(block, id);

  if (prompt.length === 0) {
    log.error(`Agent ${id}: Empty prompt extracted — this agent will fail`);
  } else if (prompt.length < 50) {
    log.warn(`Agent ${id}: Very short prompt (${prompt.length} chars) — may be truncated`);
  }

  return {
    id,
    name: header.name,
    service,
    keyFiles,
    worktreeBranch,
    useTeam,
    prompt,
    isMergeAgent,
  };
}

// ---------------------------------------------------------------------------
// Pause Directive
// ---------------------------------------------------------------------------

function parsePauseDirective(runBlock: string): PauseDirective | undefined {
  // Match: ### ⏸ PAUSE: [description]
  // Also handle variant without emoji: ### PAUSE:
  const pausePattern = /^###\s*(?:⏸\s*)?PAUSE:\s*(.+)$/m;
  const headerMatch = pausePattern.exec(runBlock);
  if (!headerMatch) return undefined;

  const pauseStart = headerMatch.index;
  const subsectionBoundaries = findSubsectionBoundaries(runBlock);
  const pauseBlock = extractSubsectionBlock(
    runBlock,
    pauseStart,
    subsectionBoundaries,
  );

  // Collect blockquote lines as the description
  const lines = pauseBlock.split("\n");
  const descriptionParts: string[] = [headerMatch[1].trim()];

  for (const line of lines) {
    const bqMatch = line.match(/^>\s*(.*)$/);
    if (bqMatch) {
      descriptionParts.push(bqMatch[1].trim());
    }
  }

  const description = descriptionParts.filter(Boolean).join("\n");

  // Extract [PLACEHOLDER] patterns
  const placeholderPattern = /\[([A-Z][A-Z0-9_ ]*)\]/g;
  const placeholders: string[] = [];
  let pMatch: RegExpExecArray | null;
  while ((pMatch = placeholderPattern.exec(description)) !== null) {
    // Exclude common markdown-ish patterns that aren't placeholders
    const value = pMatch[1];
    if (!isLikelyPlaceholder(value)) continue;
    placeholders.push(value);
  }

  return {
    description,
    userInputPlaceholders: placeholders,
    requiresInput: placeholders.length > 0,
  };
}

/**
 * Heuristic: a bracketed word is a placeholder if it looks like
 * an uppercase identifier (e.g., NUMBER, TITLE FROM AGENT 3.1 OUTPUT).
 */
function isLikelyPlaceholder(value: string): boolean {
  // Must be mostly uppercase letters, digits, spaces, underscores
  return /^[A-Z][A-Z0-9 _]+$/.test(value.trim());
}

// ---------------------------------------------------------------------------
// Post-Completion Checklist
// ---------------------------------------------------------------------------

function parsePostCompletionChecklist(markdown: string): string[] {
  const section = extractSection(markdown, "## Post-Completion Checklist");
  if (!section) return [];

  const items: string[] = [];
  const lines = section.split("\n");
  for (const line of lines) {
    // Match: - [ ] text  or  - [x] text
    const match = line.match(/^-\s*\[[ x]\]\s*(.+)$/);
    if (match) {
      items.push(match[1].trim());
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// Prompt extraction
// ---------------------------------------------------------------------------

/**
 * Extract prompt text from a <details> block containing a code fence.
 *
 * Handles both triple-backtick and quadruple-backtick fences (used when
 * the prompt itself contains triple backticks).
 */
function extractPrompt(block: string, agentId: string = "?"): string {
  // Find the <details> block
  const detailsMatch = block.match(
    /<details>[\s\S]*?<\/details>/,
  );
  if (!detailsMatch) {
    // Some merge agents have their prompt as blockquote text after the header
    // without a <details> block -- return empty
    return "";
  }

  const detailsContent = detailsMatch[0];
  const lines = detailsContent.split("\n");

  // Strategy: find the outer code fence pair.
  //
  // The outer opening fence is the first line that is ONLY backticks (3+),
  // optionally with whitespace. Inner fences have language tags like ```bash.
  // However, some outer fences also lack language tags, and some inner close
  // fences are bare ```.
  //
  // Robust approach: find the first fence-open line (bare ``` or ````+) after
  // </summary>, then find its matching close by tracking fence nesting.
  // A fence pair is matched when the closing fence uses the same or more
  // backticks as the opener.

  let fenceStart = -1;
  let fenceBacktickCount = 0;
  let pastSummary = false;

  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes("</summary>")) {
      pastSummary = true;
      continue;
    }
    if (!pastSummary) continue;

    const backtickMatch = lines[i].match(/^(`{3,})\s*$/);
    if (backtickMatch) {
      fenceStart = i;
      fenceBacktickCount = backtickMatch[1].length;
      break;
    }
  }

  if (fenceStart !== -1) {
    // Find the matching close: the last line before </details> that is a
    // bare backtick fence with >= fenceBacktickCount backticks.
    let fenceEnd = -1;
    for (let i = lines.length - 1; i > fenceStart; i--) {
      const closeMatch = lines[i].match(/^(`{3,})\s*$/);
      if (closeMatch && closeMatch[1].length >= fenceBacktickCount) {
        fenceEnd = i;
        break;
      }
    }

    if (fenceEnd !== -1 && fenceEnd > fenceStart) {
      // Extract everything between the fence lines
      return lines.slice(fenceStart + 1, fenceEnd).join("\n").trim();
    }
  }

  // Fallback: extract everything between </summary> and </details>,
  // stripping any leading/trailing bare backtick fence lines.
  const summaryEnd = detailsContent.indexOf("</summary>");
  const detailsEnd = detailsContent.indexOf("</details>");
  if (summaryEnd !== -1 && detailsEnd !== -1 && detailsEnd > summaryEnd) {
    const summaryCloseEnd = summaryEnd + "</summary>".length;
    const rawContent = detailsContent.slice(summaryCloseEnd, detailsEnd);
    const contentLines = rawContent.split("\n");

    // Strip leading bare backtick fence lines
    while (contentLines.length > 0 && /^`{3,}\s*$/.test(contentLines[0].trim())) {
      contentLines.shift();
    }
    // Strip trailing bare backtick fence lines
    while (contentLines.length > 0 && /^`{3,}\s*$/.test(contentLines[contentLines.length - 1].trim())) {
      contentLines.pop();
    }

    const fallbackPrompt = contentLines.join("\n").trim();
    if (fallbackPrompt.length > 0) {
      log.warn(`Agent ${agentId}: Prompt extracted using fallback method — check for formatting issues`);
      return fallbackPrompt;
    }
  }

  return "";
}

// ---------------------------------------------------------------------------
// Utility: section extraction
// ---------------------------------------------------------------------------

/**
 * Extract a section from the markdown starting at the given heading,
 * ending at the next heading of equal or higher level, or at ---,
 * or at end of file.
 */
function extractSection(markdown: string, heading: string): string {
  const headingLevel = heading.match(/^(#+)/)?.[1].length ?? 2;
  const escapedHeading = escapeRegex(heading);
  const pattern = new RegExp(`^${escapedHeading}\\b[^\n]*`, "m");
  const match = pattern.exec(markdown);
  if (!match) return "";

  const start = match.index;

  // Find the end: next heading of same or higher level, or --- separator
  const afterHeading = markdown.slice(start + match[0].length);
  const endPattern = new RegExp(
    `^(?:#{1,${headingLevel}}\\s|---\\s*$)`,
    "m",
  );
  const endMatch = endPattern.exec(afterHeading);

  const sectionText = endMatch
    ? afterHeading.slice(0, endMatch.index)
    : afterHeading;

  return (match[0] + sectionText).trim();
}

// ---------------------------------------------------------------------------
// Utility: blockquote bold value extraction
// ---------------------------------------------------------------------------

/**
 * Extract a value from a blockquote line like:
 *   > **Key**: value text here
 *
 * The key match is case-insensitive and supports partial matching
 * (e.g., "Why parallel" matches "Why parallel" in the bold).
 */
function extractBlockquoteBold(block: string, key: string): string | null {
  // Build a pattern that matches the key in bold within a blockquote
  const escapedKey = escapeRegex(key);
  const pattern = new RegExp(
    `^>\\s*\\*\\*${escapedKey}[^*]*\\*\\*:?\\s*(.+)$`,
    "mi",
  );
  const match = pattern.exec(block);
  return match ? match[1].trim() : null;
}

/**
 * Extract a bold value from a list item like:
 *   - **Key**: value text here
 */
function extractBoldValue(section: string, key: string): string {
  const escapedKey = escapeRegex(key);
  const pattern = new RegExp(
    `[-*]\\s*\\*\\*${escapedKey}\\*\\*:?\\s*(.+)$`,
    "mi",
  );
  const match = pattern.exec(section);
  return match ? match[1].trim() : "";
}

// ---------------------------------------------------------------------------
// Utility: subsection boundaries
// ---------------------------------------------------------------------------

/**
 * Find positions of ### headers and --- separators in a block,
 * but exclude any that fall inside <details>...</details> regions.
 *
 * Prompts inside <details> blocks can contain arbitrary markdown,
 * including ### headers. Those must not be treated as subsection boundaries.
 */
function findSubsectionBoundaries(block: string): number[] {
  // First, find all <details>...</details> ranges to exclude
  const excludedRanges = findDetailsRanges(block);

  const boundaries: number[] = [];

  const pattern = /^###\s/gm;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block)) !== null) {
    if (!isInRange(match.index, excludedRanges)) {
      boundaries.push(match.index);
    }
  }

  // Also treat --- as a boundary (only outside <details>)
  const hrPattern = /^---\s*$/gm;
  while ((match = hrPattern.exec(block)) !== null) {
    if (!isInRange(match.index, excludedRanges)) {
      boundaries.push(match.index);
    }
  }

  boundaries.sort((a, b) => a - b);
  return boundaries;
}

/**
 * Find all [start, end] ranges of <details>...</details> blocks in text.
 */
function findDetailsRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const openPattern = /<details>/gi;
  let match: RegExpExecArray | null;
  while ((match = openPattern.exec(text)) !== null) {
    const openStart = match.index;
    const closeIndex = text.indexOf("</details>", openStart);
    if (closeIndex !== -1) {
      ranges.push([openStart, closeIndex + "</details>".length]);
    } else {
      // Unclosed <details> -- treat rest of text as inside
      ranges.push([openStart, text.length]);
    }
  }
  return ranges;
}

function isInRange(pos: number, ranges: Array<[number, number]>): boolean {
  return ranges.some(([start, end]) => pos >= start && pos < end);
}

function extractSubsectionBlock(
  runBlock: string,
  startIndex: number,
  boundaries: number[],
): string {
  const nextBoundary = boundaries.find((b) => b > startIndex);
  const end = nextBoundary ?? runBlock.length;
  return runBlock.slice(startIndex, end);
}

// ---------------------------------------------------------------------------
// Utility: field parsers
// ---------------------------------------------------------------------------

/**
 * Parse the leading integer from a string like "4 (Run 0 & Run 1 parallel...)"
 * or "10 + 2 merge agents" or "6".
 */
function parseLeadingInt(str: string): number {
  const match = str.match(/(\d+)/);
  return match ? parseInt(match[1], 10) : 0;
}

/**
 * Parse a run reference like "Run 1" into the number 1.
 */
function parseRunReference(str: string): number | undefined {
  const match = str.match(/Run\s+(\d+)/i);
  return match ? parseInt(match[1], 10) : undefined;
}

/**
 * Parse the key files string into an array.
 * Handles backtick-wrapped paths and comma separation.
 * Example: "`file1.ts`, `file2.ts`, `dir/file3.ts` (read only)"
 */
function parseKeyFiles(str: string): string[] {
  if (!str || str.toLowerCase() === "none" || str.toLowerCase().startsWith("none")) {
    return [];
  }

  // Split on commas, then clean each entry
  const parts = str.split(",").map((s) => s.trim()).filter(Boolean);
  const files: string[] = [];

  for (const part of parts) {
    // Extract the path from backticks if present
    const backtickMatch = part.match(/`([^`]+)`/);
    if (backtickMatch) {
      files.push(backtickMatch[1]);
    } else {
      // Take the first word-like path (no parenthetical annotations)
      const cleaned = part.replace(/\s*\(.*?\)\s*$/, "").trim();
      if (cleaned && !cleaned.startsWith("(")) {
        files.push(cleaned);
      }
    }
  }

  return files;
}

/**
 * Parse the worktree branch field.
 * Returns null for "N/A" variants, otherwise the branch name.
 * Handles: `run-1/agent-1-desc`, "N/A", "N/A — explanation"
 */
function parseWorktreeBranch(str: string): string | null {
  if (!str) return null;

  const trimmed = str.trim();

  // Check for N/A variants
  if (/^N\/?A/i.test(trimmed)) return null;

  // Extract from backticks
  const backtickMatch = trimmed.match(/`([^`]+)`/);
  if (backtickMatch) {
    return backtickMatch[1];
  }

  // If no backticks, take the value as-is (strip trailing annotations)
  const cleaned = trimmed.replace(/\s*[-—]\s*.+$/, "").trim();
  return cleaned || null;
}

// ---------------------------------------------------------------------------
// Utility: regex escape
// ---------------------------------------------------------------------------

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
