export interface StrictJsonParseOptions<T extends Record<string, unknown> = Record<string, unknown>> {
  rawStdout: string;
  exitCode?: number | null;
  requiredFields?: ReadonlyArray<keyof T & string>;
  requireObject?: boolean;
  throwOnNonZeroExit?: boolean;
  context?: string;
}

export class StrictJsonContractError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'StrictJsonContractError';
    this.code = code;
  }
}

export function sanitizeJsonDiagnosticText(text: string): string {
  if (!text) return '';
  let safe = String(text);
  safe = safe.replace(
    /(JWT_SECRET|SAM_ATT_DB_PASSWORD|DB_PASSWORD|SAM_ATT_ANCESTRY_PROOF_SECRET|GITHUB_TOKEN|API_KEY|PASSWORD|SECRET|TOKEN)\s*([:=])\s*("[^"]*"|'[^']*'|[^\r\n\s,;]+)/gi,
    '$1$2[REDACTED]',
  );
  safe = safe.replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]');
  return safe;
}

export function parseStrictJsonOutput<T extends Record<string, unknown> = Record<string, unknown>>(
  options: StrictJsonParseOptions<T>,
): T {
  const {
    rawStdout,
    exitCode = null,
    requiredFields = [],
    requireObject = true,
    throwOnNonZeroExit = false,
    context = 'CliJson',
  } = options;
  const exitDisplay = exitCode === null || exitCode === undefined ? 'unknown' : String(exitCode);

  if (typeof rawStdout !== 'string' || rawStdout.trim().length === 0) {
    throw new StrictJsonContractError(
      'EMPTY_JSON_STDOUT',
      `[${context}] Command produced empty stdout (ExitCode=${exitDisplay}).`,
    );
  }

  const trimmed = rawStdout.trim();
  const looksLikeObject = trimmed.startsWith('{') && trimmed.endsWith('}');
  const looksLikeArray = trimmed.startsWith('[') && trimmed.endsWith(']');

  if (!looksLikeObject && !looksLikeArray) {
    const preview = sanitizeJsonDiagnosticText(trimmed).slice(0, 240);
    throw new StrictJsonContractError(
      'MIXED_STDOUT_WITH_JSON',
      `[${context}] Stdout contains non-JSON text or mixed console output (ExitCode=${exitDisplay}): ${preview}`,
    );
  }

  if (requireObject && !looksLikeObject) {
    throw new StrictJsonContractError(
      'JSON_ROOT_NOT_OBJECT',
      `[${context}] Expected a single JSON object on stdout (ExitCode=${exitDisplay}).`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new StrictJsonContractError(
      'MALFORMED_JSON_OUTPUT',
      `[${context}] Failed to parse single valid JSON document from stdout (ExitCode=${exitDisplay}): ${sanitizeJsonDiagnosticText(msg)}`,
    );
  }

  if (requireObject && (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))) {
    throw new StrictJsonContractError(
      'JSON_ROOT_NOT_OBJECT',
      `[${context}] Parsed JSON root value must be an object (ExitCode=${exitDisplay}).`,
    );
  }

  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    for (const field of requiredFields) {
      if (!(field in obj)) {
        throw new StrictJsonContractError(
          'JSON_MISSING_REQUIRED_FIELD',
          `[${context}] JSON payload missing required field '${field}' (ExitCode=${exitDisplay}).`,
        );
      }
    }

    if (exitCode === 0 && typeof obj.ok === 'boolean' && obj.ok === false) {
      throw new StrictJsonContractError(
        'ZERO_EXIT_UNSUCCESSFUL_OPERATION',
        `[${context}] Process exited 0 while JSON payload reported ok=false.`,
      );
    }
  }

  if (throwOnNonZeroExit && exitCode !== null && exitCode !== undefined && exitCode !== 0) {
    throw new StrictJsonContractError(
      'NONZERO_EXIT_WITH_JSON',
      `[${context}] Process exited with non-zero code ${exitDisplay}.`,
    );
  }

  return parsed as T;
}
