export interface ParsedApiResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

/**
 * Safely reads an API response without throwing SyntaxError if an upstream
 * proxy or server returns HTML or plain text instead of JSON.
 */
export async function readApiResponse<T = Record<string, unknown>>(
  response: Response,
): Promise<ParsedApiResult<T>> {
  let rawText = '';
  try {
    rawText = await response.text();
  } catch (err) {
    return {
      ok: false,
      status: response.status,
      data: null,
      error: err instanceof Error ? err.message : `Failed to read server response (HTTP ${response.status}).`,
    };
  }

  let parsed: (T & { error?: string; message?: string }) | null = null;
  if (rawText) {
    try {
      parsed = JSON.parse(rawText) as T & { error?: string; message?: string };
    } catch {
      parsed = null;
    }
  }

  if (response.ok) {
    return {
      ok: true,
      status: response.status,
      data: parsed,
      error: null,
    };
  }

  const serverError =
    parsed?.error ||
    parsed?.message ||
    (rawText.trim().startsWith('<')
      ? `Server returned an unexpected HTML error page (HTTP ${response.status}).`
      : rawText.trim() || `Request failed with HTTP ${response.status}.`);

  return {
    ok: false,
    status: response.status,
    data: parsed,
    error: serverError,
  };
}
