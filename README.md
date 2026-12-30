# Automatio Activities for Temporal

Ready-made [Temporal](https://temporal.io) Activities for [Automatio](https://automatio.ai): give the agent a goal and wait durably for the finished result, search the web, read a page, take a screenshot.

Automatio is one AI agent for automation, coding and research, in one chat. You describe a job in plain words; the agent opens a real browser, does research, writes and runs code, and brings back the finished result.

A task takes from ten seconds to many minutes. Temporal is a good place to wait for it: when a Worker stops in the middle, the next attempt finds the same task and goes on waiting. It does not start, or pay for, a second one.

## Install

```bash
npm install https://github.com/automatio-co/automatio-temporal/releases/download/v0.1.0/automatio-ai-temporal-0.1.0.tgz
```

Create an API key at https://automatio.ai/integrations?tab=api-keys and set it as `AUTOMATIO_API_KEY` where the Worker runs. An account is free to start, with 1,000 credits and no card.

## Use

Worker:

```ts
import { Worker } from "@temporalio/worker";
import { createAutomatioActivities } from "@automatio-ai/temporal";

const worker = await Worker.create({
  taskQueue: "automatio",
  workflowsPath: new URL("./workflows.js", import.meta.url).pathname,
  activities: createAutomatioActivities(), // or { apiKey, pollIntervalMs }
});
await worker.run();
```

Workflow (import the type only, so no Node.js code gets into the Workflow bundle):

```ts
import { proxyActivities } from "@temporalio/workflow";
import type { AutomatioActivities } from "@automatio-ai/temporal";

const web = proxyActivities<AutomatioActivities>({
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3 },
});
const agent = proxyActivities<AutomatioActivities>({
  startToCloseTimeout: "1 hour",
  heartbeatTimeout: "1 minute",
});

export async function pageNote(url: string) {
  const page = await web.automatioReadPage({ url });
  const task = await agent.automatioRunTask({
    goal: `Write one sentence that says what this page is about. Use only this text:\n\n${page.content.slice(0, 3000)}`,
  });
  return task.result;
}
```

| Activity | Input | Returns |
|---|---|---|
| `automatioRunTask` | `goal`, `conversationId?`, `model?` | `jobId`, `status`, `result`, `creditsSpent` |
| `automatioSearchWeb` | `query`, `country?`, `language?` | results with `title`, `url`, `description` |
| `automatioReadPage` | `url` | `title`, `content` (Markdown) |
| `automatioScreenshot` | `url`, `device?`, `fullPage?` | `screenshotUrl`, `expiresAt` |

## What happens when something goes wrong

- **A Worker stops, or the network fails:** Temporal starts the Activity again. The job id comes from the last heartbeat, or from an idempotency key made of the Workflow, its run, the Activity and the input.
- **The agent asks a question:** the Activity fails without a retry, with the type `AutomatioInputNeeded`, the question in the message and the task in the details. To answer, run a new task with `conversationId` set to the `jobId`.
- **The task fails:** `AutomatioTaskFailed`, without a retry. Start a new Activity to try again.
- **The key is wrong or has no credits:** `AutomatioError`, without a retry, and the message says what to do.
- **You cancel the Workflow:** the Activity stops waiting. The agent goes on, because the API has no cancel call. Stop it in Automatio.

Set `heartbeatTimeout` on `automatioRunTask`. Without it, cancellation and a lost Worker are noticed only at the end of `startToCloseTimeout`.

## Try it

This starts a local Temporal server and a Worker, runs the Workflow above once, and stops both:

```bash
git clone https://github.com/automatio-co/automatio-temporal && cd automatio-temporal
npm install
AUTOMATIO_API_KEY=aut_... npm run example -- https://temporal.io/
```

`npm test` runs the unit tests. `npm run test:server` runs the Workflow on a local server, without a key against a stand-in for the API.

MIT licence. Questions: support@automatio.ai. This package is made by Automatio, not by Temporal Technologies.
