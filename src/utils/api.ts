export interface ParsedApiResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  requestId: string | null;
  data: T | null;
  error: string | null;
}

const CLIENT_SENSITIVE_KEY_PATTERN =
  /password|secret|pepper|token|code_hash|activationcode|recoverycode|adminactivationcode|bootstrapkey|authorization|apikey/i;

function sanitizeClientContext(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > 300 ? `${value.slice(0, 300)}...[truncated]` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeClientContext(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (CLIENT_SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeClientContext(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function logClientError(
  scope: string,
  event: string,
  error: unknown,
  context: Record<string, unknown> = {},
): void {
  const normalizedError =
    error instanceof Error
      ? { name: error.name, message: error.message }
      : { message: String(error) };

  console.error(`[Portal][${scope}] ${event}`, {
    timestamp: new Date().toISOString(),
    error: normalizedError,
    ...(sanitizeClientContext(context) as Record<string, unknown>),
  });
}

/**
 * Safely reads an API response without throwing SyntaxError if an upstream
 * proxy or server returns HTML or plain text instead of JSON.
 * Logs structured diagnostics on failure and preserves server requestId.
 */
export async function readApiResponse<T = Record<string, unknown>>(
  response: Response,
): Promise<ParsedApiResult<T>> {
  const headerRequestId = response.headers.get('X-Request-Id');
  let rawText = '';

  try {
    rawText = await response.text();
  } catch (err) {
    const message =
      err instanceof Error
        ? `Failed to read server response (HTTP ${response.status}): ${err.message}`
        : `Failed to read server response (HTTP ${response.status}).`;

    logClientError('api', 'RESPONSE_BODY_READ_FAILED', err, {
      url: response.url,
      status: response.status,
      requestId: headerRequestId,
    });

    return {
      ok: false,
      status: response.status,
      requestId: headerRequestId,
      data: null,
      error: headerRequestId ? `${message} (Ref: ${headerRequestId})` : message,
    };
  }

  let parsed: (T & { error?: string; message?: string; requestId?: string }) | null = null;
  if (rawText) {
    try {
      parsed = JSON.parse(rawText) as T & {
        error?: string;
        message?: string;
        requestId?: string;
      };
    } catch {
      parsed = null;
    }
  }

  const requestId = parsed?.requestId || headerRequestId || null;

  if (response.ok) {
    return {
      ok: true,
      status: response.status,
      requestId,
      data: parsed,
      error: null,
    };
  }

  const baseError =
    parsed?.error ||
    parsed?.message ||
    (rawText.trim().startsWith('<')
      ? `Server returned an unexpected HTML error page (HTTP ${response.status}).`
      : rawText.trim() || `Request failed with HTTP ${response.status}.`);

  logClientError('api', 'HTTP_ERROR_RESPONSE', new Error(baseError), {
    url: response.url,
    status: response.status,
    requestId,
    nonJsonPayload: !parsed && Boolean(rawText),
    rawSnippet: !parsed && rawText ? rawText.slice(0, 200) : undefined,
  });

  const userError =
    requestId && !baseError.includes(requestId) ? `${baseError} (Ref: ${requestId})` : baseError;

  return {
    ok: false,
    status: response.status,
    requestId,
    data: parsed,
    error: userError,
  };
}
