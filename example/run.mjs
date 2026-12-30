// Starts a local Temporal server and a Worker, runs the Workflow once and stops both.
// AUTOMATIO_API_KEY=aut_... npm run example -- https://temporal.io/
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { createAutomatioActivities } from "../dist/index.js";

const env = await TestWorkflowEnvironment.createLocal();
try {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: "automatio",
    workflowsPath: fileURLToPath(new URL("./workflows.mjs", import.meta.url)),
    activities: createAutomatioActivities(),
  });
  const result = await worker.runUntil(
    env.client.workflow.execute("pageNote", {
      taskQueue: "automatio",
      workflowId: `page-note-${Date.now()}`,
      args: [process.argv[2] ?? "https://temporal.io/"],
    })
  );
  console.log(result);
} finally {
  await env.teardown();
}
