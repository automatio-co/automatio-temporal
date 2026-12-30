export interface AutomatioOptions {
  /** An Automatio API key. Default: the environment variable AUTOMATIO_API_KEY. */
  apiKey?: string;
}

const BASE_URL = "https://automatio.ai/api/v1";
const KEYS_URL = "https://automatio.ai/integrations?tab=api-keys";
const TIMEOUT_MS = 60_000;
const MAX_TRIES = 3;

/** A refused or failed call. The message says what to do about it. */
export class AutomatioError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "AutomatioError";
    this.status = status;
  }
}

interface RequestOptions extends AutomatioOptions {
  body?: unknown;
  signal?: AbortSignal;
  /** False for a call that costs credits each time: it is repeated only when it was refused before it ran (429). */
  repeatable?: boolean;
}

export async function request<T>(
  path: string,
  { apiKey, body, signal, repeatable = true }: RequestOptions
): Promise<T> {
  const key = (apiKey ?? process.env.AUTOMATIO_API_KEY ?? "").trim();
  if (!key) {
    throw new AutomatioError(
      `Set AUTOMATIO_API_KEY or pass apiKey. Create a key at ${KEYS_URL}.`
    );
  }
  for (let attempt = 1; ; attempt++) {
    const last = attempt >= MAX_TRIES;
    let response: Response;
    try {
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      response = await fetch(BASE_URL + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${key}`,
          accept: "application/json",
          ...(body !== undefined && { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        // The key goes to automatio.ai only.
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (last || !repeatable) {
        throw new AutomatioError(
          `Could not reach Automatio: ${error instanceof Error ? error.message : "network error"}`
        );
      }
      await wait(attempt * 1000, signal);
      continue;
    }
    if (response.ok) {
      return (await response.json()) as T;
    }
    const again =
      response.status === 429 || (repeatable && response.status >= 500);
    if (again && !last) {
      const seconds = Number(response.headers.get("retry-after"));
      await wait(
        seconds > 0 ? Math.min(seconds, 60) * 1000 : attempt * 1000,
        signal
      );
      continue;
    }
    throw new AutomatioError(await refusal(response), response.status);
  }
}

/** Calls one data tool. */
export async function callTool<T>(
  tool: string,
  params: unknown,
  options: RequestOptions
): Promise<T> {
  const answer = await request<{ success?: boolean; data?: T; error?: string }>(
    `/tools/${tool}`,
    { ...options, body: params, repeatable: false }
  );
  if (answer.success === false || !answer.data) {
    throw new AutomatioError(
      answer.error ?? "Automatio returned an answer without data."
    );
  }
  return answer.data;
}

async function refusal(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
    remedy?: { action?: unknown; url?: unknown };
  } | null;
  const said =
    typeof body?.error === "string" ? body.error : "The call was refused.";
  const fix = [body?.remedy?.action, body?.remedy?.url].filter(
    (part) => typeof part === "string"
  );
  return [`Automatio (${response.status}): ${said}`, ...fix].join(" ");
}

export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}
