// Runs the example Workflow on a local Temporal server. With AUTOMATIO_API_KEY it calls the live API and costs
// a few credits. Without it the calls go to a stand-in, which also makes the first attempt fail.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { createAutomatioActivities } from "../dist/index.js";

const live = Boolean(process.env.AUTOMATIO_API_KEY);

test("the example Workflow", { timeout: 600_000 }, async () => {
  const keys = new Set();
  if (!live) {
    const realFetch = globalThis.fetch;
    let polls = 0;
    globalThis.fetch = async (url, init) => {
      if (!String(url).startsWith("https://automatio.ai/")) {
        return realFetch(url, init);
      }
      const path = new URL(url).pathname;
      if (path.endsWith("/web_read_url")) {
        return Response.json({ success: true, data: { title: "Temporal", content: "Text" } });
      }
      if (path.endsWith("/agent")) {
        keys.add(JSON.parse(init.body).idempotencyKey);
        return Response.json({ jobId: "j1", status: "running" }, { status: 202 });
      }
      polls += 1;
      // Refused three times: the client gives up, Temporal retries the Activity.
      return polls <= 3
        ? new Response("", { status: 502 })
        : Response.json({ jobId: "j1", status: "completed", result: "A note.", creditsSpent: 1 });
    };
  }
  const env = await TestWorkflowEnvironment.createLocal();
  try {
    const agent = createAutomatioActivities({ apiKey: process.env.AUTOMATIO_API_KEY ?? "test-key" });
    const web = createAutomatioActivities({
      apiKey: process.env.AUTOMATIO_DATA_KEY ?? process.env.AUTOMATIO_API_KEY ?? "test-key",
    });
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: "automatio",
      workflowsPath: fileURLToPath(new URL("../example/workflows.mjs", import.meta.url)),
      activities: { ...web, automatioRunTask: agent.automatioRunTask },
    });
    const result = await worker.runUntil(
      env.client.workflow.execute("pageNote", {
        taskQueue: "automatio",
        workflowId: `page-note-${Date.now()}`,
        args: ["https://temporal.io/"],
      })
    );
    console.log(result);
    assert.ok(result.title);
    assert.ok(result.note);
    if (!live) {
      assert.equal(keys.size, 1);
    }
  } finally {
    await env.teardown();
  }
});
