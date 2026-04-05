export interface ClaudeResult {
  type: 'result';
  subtype: 'success' | 'error_max_turns' | 'error';
  sessionId: string;
  costUsd: number;
  result: string;
  isError: boolean;
  model?: string;
}

interface ClaudeRawOutput {
  type: string;
  subtype: string;
  session_id: string;
  total_cost_usd: number;
  result: string;
  model?: string;
}

/**
 * Parses the JSON output from `claude -p --output-format json`.
 *
 * The stdout is expected to be a single JSON object with the shape:
 * ```json
 * {
 *   "type": "result",
 *   "subtype": "success" | "error_max_turns",
 *   "session_id": "...",
 *   "total_cost_usd": 0.123,
 *   "result": "..."
 * }
 * ```
 *
 * Returns a normalized ClaudeResult. On malformed JSON, returns an error result.
 */
export function parseClaudeJsonOutput(stdout: string): ClaudeResult {
  const trimmed = stdout.trim();

  if (!trimmed) {
    return {
      type: 'result',
      subtype: 'error',
      sessionId: '',
      costUsd: 0,
      result: 'Empty output from Claude CLI',
      isError: true,
    };
  }

  let raw: ClaudeRawOutput;

  try {
    raw = JSON.parse(trimmed) as ClaudeRawOutput;
  } catch {
    return {
      type: 'result',
      subtype: 'error',
      sessionId: '',
      costUsd: 0,
      result: `Malformed JSON from Claude CLI: ${trimmed.slice(0, 200)}`,
      isError: true,
    };
  }

  const subtype = normalizeSubtype(raw.subtype);
  const isError = subtype !== 'success';

  return {
    type: 'result',
    subtype,
    sessionId: raw.session_id ?? '',
    costUsd: typeof raw.total_cost_usd === 'number' ? raw.total_cost_usd : 0,
    result: typeof raw.result === 'string' ? raw.result : '',
    isError,
    model: typeof raw.model === 'string' ? raw.model : undefined,
  };
}

function normalizeSubtype(
  value: unknown,
): 'success' | 'error_max_turns' | 'error' {
  if (value === 'success') return 'success';
  if (value === 'error_max_turns') return 'error_max_turns';
  return 'error';
}
