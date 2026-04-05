import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { log } from '../utils/logger.js';

const execAsync = promisify(exec);

export interface WrapperScriptOptions {
  agentId: string;
  agentName: string;
  sessionId: string;
  projectDir: string;
  statusDir: string;
}

export interface CompletionStatus {
  phase: string;
  exitCode?: number;
  completedAt?: number;
}

/**
 * Escapes a string for safe embedding inside an AppleScript single-quoted string.
 *
 * AppleScript strings are delimited by double quotes. Inside those strings,
 * backslash and double-quote characters must be escaped with a backslash.
 * We also need to be careful about the outer shell layer (the `osascript -e '...'`
 * invocation) which uses single quotes — so any literal single quotes in the
 * payload must break out of the shell string, insert an escaped quote, and
 * resume the shell string.
 */
function escapeForAppleScript(value: string): string {
  // First: escape backslashes and double quotes for AppleScript string literals
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  // Second: handle the outer shell single-quote layer.
  // Replace every ' with '"'"' (end single-quote, add double-quoted single-quote, resume single-quote)
  return escaped.replace(/'/g, "'\"'\"'");
}

export class MacOSTerminal {
  /**
   * Opens a new Terminal.app tab and runs the given command in it.
   * If Terminal.app is not running, `activate` will launch it.
   */
  async openTab(title: string, command: string): Promise<void> {
    const escapedCommand = escapeForAppleScript(command);
    const escapedTitle = escapeForAppleScript(title);

    // Run the command in a new tab
    const doScriptApple =
      `tell application "Terminal"\n` +
      `  activate\n` +
      `  do script "${escapedCommand}"\n` +
      `end tell`;

    log.info(`Opening Terminal tab: ${title}`);

    try {
      await execAsync(`osascript -e '${doScriptApple}'`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error(`Failed to open Terminal tab: ${message}`);
      throw err;
    }

    // Set the tab title
    const setTitleApple =
      `tell application "Terminal"\n` +
      `  set custom title of selected tab of front window to "${escapedTitle}"\n` +
      `end tell`;

    try {
      await execAsync(`osascript -e '${setTitleApple}'`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.warn(`Failed to set tab title: ${message}`);
      // Non-fatal — the tab is already open with the command running
    }
  }

  /**
   * Opens a new Terminal.app window and runs the given command in it.
   * Useful for the first tab when no Terminal window is open yet,
   * or when you explicitly want a separate window.
   */
  async openTabInNewWindow(title: string, command: string): Promise<void> {
    const escapedCommand = escapeForAppleScript(command);
    const escapedTitle = escapeForAppleScript(title);

    // Force a brand-new window by telling Terminal to open a new document,
    // then run the command in it.
    const doScriptApple =
      `tell application "Terminal"\n` +
      `  activate\n` +
      `  do script "${escapedCommand}"\n` +
      `end tell`;

    // We issue a keystroke to create a new window first.
    // Alternatively, `do script` with no `in` clause always opens a new window.
    // That matches the AppleScript behaviour: `do script` without a target window
    // opens a new one. So this is the correct approach for a new window.

    log.info(`Opening new Terminal window: ${title}`);

    try {
      await execAsync(`osascript -e '${doScriptApple}'`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error(`Failed to open Terminal window: ${message}`);
      throw err;
    }

    // Set the tab/window title
    const setTitleApple =
      `tell application "Terminal"\n` +
      `  set custom title of selected tab of front window to "${escapedTitle}"\n` +
      `end tell`;

    try {
      await execAsync(`osascript -e '${setTitleApple}'`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.warn(`Failed to set window title: ${message}`);
    }
  }

  /**
   * Opens a new Terminal.app tab that tails a log file for visual monitoring.
   */
  async openLogTab(title: string, logPath: string): Promise<void> {
    const command = `tail -f "${logPath}"`;
    await this.openTab(title, command);
  }

  /**
   * Generates a bash wrapper script that launches a Claude agent,
   * tracks its status via JSON files on disk, and prints a banner on completion.
   */
  static generateWrapperScript(options: WrapperScriptOptions): string {
    const { agentId, agentName, sessionId, projectDir, statusDir } = options;

    // Escape values for safe embedding in a bash double-quoted string.
    // We escape backslashes, double quotes, dollar signs, and backticks.
    const esc = (v: string): string =>
      v.replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\$/g, '\\$')
        .replace(/`/g, '\\`');

    return [
      '#!/bin/bash',
      `AGENT_ID="${esc(agentId)}"`,
      `STATUS_DIR="${esc(statusDir)}"`,
      `PROJECT_DIR="${esc(projectDir)}"`,
      `SESSION_ID="${esc(sessionId)}"`,
      '',
      'mkdir -p "$STATUS_DIR"',
      `echo '{"phase":"executing","agentId":"'$AGENT_ID'","startedAt":'$(date +%s)'}' > "$STATUS_DIR/agent-$AGENT_ID.json.tmp"`,
      `mv "$STATUS_DIR/agent-$AGENT_ID.json.tmp" "$STATUS_DIR/agent-$AGENT_ID.json"`,
      '',
      'cd "$PROJECT_DIR"',
      'claude --dangerously-skip-permissions --resume "$SESSION_ID"',
      '',
      'EXIT_CODE=$?',
      `echo '{"phase":"completed","agentId":"'$AGENT_ID'","exitCode":'$EXIT_CODE',"completedAt":'$(date +%s)'}' > "$STATUS_DIR/agent-$AGENT_ID.json.tmp"`,
      `mv "$STATUS_DIR/agent-$AGENT_ID.json.tmp" "$STATUS_DIR/agent-$AGENT_ID.json"`,
      '',
      'echo ""',
      'echo "======================================="',
      `echo " Agent $AGENT_ID: ${esc(agentName)}"`,
      'echo " Completed (exit code: $EXIT_CODE)"',
      'echo "======================================="',
      '',
    ].join('\n');
  }

  /**
   * Writes the wrapper script to disk and makes it executable.
   */
  static async writeWrapperScript(
    scriptPath: string,
    options: WrapperScriptOptions,
  ): Promise<void> {
    const dir = path.dirname(scriptPath);
    await mkdir(dir, { recursive: true });

    const script = MacOSTerminal.generateWrapperScript(options);
    await writeFile(scriptPath, script, 'utf-8');
    await chmod(scriptPath, 0o755);

    log.info(`Wrote wrapper script: ${scriptPath}`);
  }

  /**
   * Reads the status JSON file for a given agent.
   * Returns `null` if the file does not exist yet.
   */
  static async checkCompletionStatus(
    statusDir: string,
    agentId: string,
  ): Promise<CompletionStatus | null> {
    const statusPath = path.join(statusDir, `agent-${agentId}.json`);

    try {
      const raw = await readFile(statusPath, 'utf-8');
      const parsed: unknown = JSON.parse(raw);

      if (typeof parsed !== 'object' || parsed === null) {
        log.warn(`Invalid status file for agent ${agentId}: not an object`);
        return null;
      }

      const obj = parsed as Record<string, unknown>;

      const status: CompletionStatus = {
        phase: typeof obj['phase'] === 'string' ? obj['phase'] : 'unknown',
      };

      if (typeof obj['exitCode'] === 'number') {
        status.exitCode = obj['exitCode'];
      }

      if (typeof obj['completedAt'] === 'number') {
        status.completedAt = obj['completedAt'];
      }

      return status;
    } catch (err) {
      // ENOENT means the file hasn't been written yet — totally expected
      if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }

      const message = err instanceof Error ? err.message : String(err);
      log.warn(`Failed to read status for agent ${agentId}: ${message}`);
      return null;
    }
  }
}
