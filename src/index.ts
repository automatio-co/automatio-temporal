import { createHash } from "node:crypto";
import { activityInfo, cancellationSignal, heartbeat, sleep } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { AutomatioError, type AutomatioOptions, callTool, request } from "./api.js";

export { AutomatioError, type AutomatioOptions } from "./api.js";

export interface RunTaskInput {
  /** What the agent should do, in plain words. */
  goal: string;
  /** The jobId of an earlier task, to continue its conversation. */
  conversationId?: string;
  /** A model id from https://automatio.ai/api/v1/catalog. Default: the key owner's model. */
  model?: string;
}

export interface Task {
  jobId: string;
  status: "running" | "awaiting_input" | "completed" | "failed" | "cancelled";
  /** The agent's answer. Null when it is readable only in Automatio, see resultWithheld. */
  result?: string | null;
  creditsSpent?: number;
  model?: string;
  awaitingInput?: { kind?: string; input?: unknown; approval?: unknown };
  resultWithheld?: string;
}

export interface SearchWebInput {
  query: string;
  /** Two-letter country code, for a local search. */
  country?: string;
  /** Two-letter language code of the results. */
  language?: string;
}
export interface SearchResult {
  title: string;
  url: string;
  description?: string;
  date?: string;
}
export interface ReadPageInput {
  url: string;
}
export interface Page {
  url?: string;
  title?: string;
  /** The main text of the page, as Markdown. */
  content: string;
}
export interface ScreenshotInput {
  url: string;
  device?: "desktop" | "tablet" | "mobile";
  /** The whole page instead of the visible part. */
  fullPage?: boolean;
}
export interface Screenshot {
  screenshotUrl: string;
  /** When the link stops working. */
  expiresAt?: string;
}

export interface AutomatioActivitiesOptions extends AutomatioOptions {
  /** Milliseconds between two looks at a running task. Default 5000, at least 1000. */
  pollIntervalMs?: number;
}

/** Statuses that stay the same until a person changes something, so a retry is no use. */
const PERMANENT = new Set([400, 401, 402, 403, 404, 409]);

/**
 * The Activities to register on a Worker:
 * `Worker.create({ activities: createAutomatioActivities(), ... })`.
 */
export function createAutomatioActivities(options: AutomatioActivitiesOptions = {}) {
  const { apiKey } = options;
  const pollIntervalMs = Math.max(options.pollIntervalMs ?? 5000, 1000);

  return {
    /**
     * Gives the agent a goal and returns the finished task.
     * Set a heartbeatTimeout, so that cancellation arrives and a lost Worker is noticed.
     */
    async automatioRunTask(input: RunTaskInput): Promise<Task> {
      return guarded(async () => {
        const signal = cancellationSignal();
        const jobId = resumedJobId() ?? (await start(input, { apiKey, signal }));
        for (;;) {
          heartbeat({ jobId });
          const task = await request<Task>(`/agent/${encodeURIComponent(jobId)}`, { apiKey, signal });
          if (task.status !== "running") {
            return ended({ ...task, jobId });
          }
          await sleep(pollIntervalMs);
        }
      });
    },

    /** Searches the web. */
    async automatioSearchWeb(input: SearchWebInput): Promise<SearchResult[]> {
      return guarded(async () => {
        const data = await callTool<{ results?: SearchResult[] }>("web_search", input, {
          apiKey,
          signal: cancellationSignal(),
        });
        return data.results ?? [];
      });
    },

    /** Reads the main text of a page. */
    async automatioReadPage(input: ReadPageInput): Promise<Page> {
      return guarded(() => callTool<Page>("web_read_url", input, { apiKey, signal: cancellationSignal() }));
    },

    /** Takes a picture of a page and returns a link to it. */
    async automatioScreenshot(input: ScreenshotInput): Promise<Screenshot> {
      return guarded(() => callTool<Screenshot>("web_screenshot", input, { apiKey, signal: cancellationSignal() }));
    },
  };
}

/** For `proxyActivities<AutomatioActivities>()` in a Workflow. */
export type AutomatioActivities = ReturnType<typeof createAutomatioActivities>;

function resumedJobId(): string | undefined {
  const details = activityInfo().heartbeatDetails as { jobId?: unknown } | undefined;
  return typeof details?.jobId === "string" ? details.jobId : undefined;
}

async function start(input: RunTaskInput, options: { apiKey?: string; signal: AbortSignal }): Promise<string> {
  const { workflowExecution, activityId } = activityInfo();
  // The same for every attempt of this Activity: a retry finds the task the first attempt started.
  const id = JSON.stringify([workflowExecution?.workflowId, workflowExecution?.runId, activityId, input]);
  const { jobId } = await request<{ jobId: string }>("/agent", {
    ...options,
    body: { ...input, idempotencyKey: `temporal-${createHash("sha256").update(id).digest("hex").slice(0, 40)}` },
  });
  return jobId;
}

function ended(task: Task): Task {
  if (task.status === "completed") {
    return task;
  }
  if (task.status === "awaiting_input") {
    const asked = task.awaitingInput?.input ?? task.awaitingInput?.approval ?? task.awaitingInput?.kind;
    const text = typeof asked === "string" ? asked : JSON.stringify(asked ?? "no text");
    throw ApplicationFailure.nonRetryable(
      `Automatio task ${task.jobId} waits for an answer: ${text.slice(0, 2000)}`,
      "AutomatioInputNeeded",
      task
    );
  }
  // A new attempt would find the same ended task, so there is nothing to retry here.
  throw ApplicationFailure.nonRetryable(
    `Automatio task ${task.jobId} ended as ${task.status}. ${task.result ?? ""}`.trim(),
    "AutomatioTaskFailed",
    task
  );
}

async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof AutomatioError) {
      throw ApplicationFailure.create({
        message: error.message,
        type: "AutomatioError",
        nonRetryable: error.status !== undefined && PERMANENT.has(error.status),
        details: [{ status: error.status }],
      });
    }
    throw error;
  }
}
