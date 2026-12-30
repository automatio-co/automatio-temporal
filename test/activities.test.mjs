import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { MockActivityEnvironment } from "@temporalio/testing";
import { createAutomatioActivities } from "../dist/index.js";

const realFetch = globalThis.fetch;
let calls;
let answers;
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

beforeEach(() => {
  calls = [];
  answers = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(init.headers.authorization, "Bearer test-key");
    assert.equal(init.redirect, "error");
    calls.push({ path: new URL(url).pathname.replace("/api/v1", ""), body: init.body && JSON.parse(init.body) });
    const next = answers.shift();
    assert.ok(next, `no answer prepared for ${url}`);
    return next;
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const activities = createAutomatioActivities({ apiKey: "test-key", pollIntervalMs: 1000 });
const run = (name, input, info) => new MockActivityEnvironment(info).run(activities[name], input);

test("starts a task, waits and returns it", async () => {
  answers = [
    json({ jobId: "j1", status: "running" }, 202),
    json({ jobId: "j1", status: "running" }),
    json({ jobId: "j1", status: "completed", result: "Hi", creditsSpent: 2 }),
  ];
  const env = new MockActivityEnvironment();
  const beats = [];
  env.on("heartbeat", (details) => beats.push(details));
  const task = await env.run(activities.automatioRunTask, { goal: "Say hi" });
  assert.equal(task.result, "Hi");
  assert.deepEqual(calls.map((c) => c.path), ["/agent", "/agent/j1", "/agent/j1"]);
  assert.deepEqual(beats, [{ jobId: "j1" }, { jobId: "j1" }]);
});

test("every attempt sends the same idempotency key, another goal another one", async () => {
  const keys = [];
  for (const [attempt, goal] of [[1, "A"], [2, "A"], [1, "B"]]) {
    answers = [json({ jobId: "j", status: "running" }, 202), json({ status: "completed" })];
    calls = [];
    await run("automatioRunTask", { goal }, { attempt });
    keys.push(calls[0].body.idempotencyKey);
  }
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
  assert.match(keys[0], /^temporal-[0-9a-f]{40}$/);
});

test("a retry goes on with the task of the last heartbeat", async () => {
  answers = [json({ status: "completed", result: "Hi" })];
  await run("automatioRunTask", { goal: "Say hi" }, { heartbeatDetails: { jobId: "old" } });
  assert.deepEqual(calls.map((c) => c.path), ["/agent/old"]);
});

test("cancellation stops the wait", async () => {
  answers = [json({ jobId: "j1" }, 202), json({ status: "running" })];
  const env = new MockActivityEnvironment();
  const running = env.run(activities.automatioRunTask, { goal: "Say hi" });
  setTimeout(() => env.cancel(), 100);
  await assert.rejects(running, { name: "CancelledFailure" });
});

test("a question and a failed task are not retried", async () => {
  answers = [json({ jobId: "j1" }, 202), json({ status: "awaiting_input", awaitingInput: { input: "Which city?" } })];
  await assert.rejects(run("automatioRunTask", { goal: "x" }), (e) => {
    assert.equal(e.type, "AutomatioInputNeeded");
    assert.equal(e.nonRetryable, true);
    assert.match(e.message, /Which city\?/);
    return true;
  });
  answers = [json({ jobId: "j1" }, 202), json({ status: "failed" })];
  await assert.rejects(run("automatioRunTask", { goal: "x" }), { type: "AutomatioTaskFailed", nonRetryable: true });
});

test("a refusal shows the remedy; only a passing one is retried", async () => {
  answers = [json({ error: "No credits.", remedy: { action: "Top up." } }, 402)];
  await assert.rejects(run("automatioReadPage", { url: "https://example.com" }), {
    message: "Automatio (402): No credits. Top up.",
    nonRetryable: true,
  });
  answers = [json({}, 502)];
  await assert.rejects(run("automatioReadPage", { url: "https://example.com" }), { nonRetryable: false });
  assert.equal(calls.length, 2);
});

test("web tools", async () => {
  answers = [
    json({ success: true, data: { results: [{ title: "T", url: "u" }] } }),
    json({ success: true, data: { title: "T", content: "# T" } }),
    json({ success: true, data: { screenshotUrl: "https://x/y.png" } }),
  ];
  assert.equal((await run("automatioSearchWeb", { query: "q" }))[0].url, "u");
  assert.equal((await run("automatioReadPage", { url: "https://example.com" })).content, "# T");
  await run("automatioScreenshot", { url: "https://example.com", fullPage: true });
  assert.deepEqual(calls.map((c) => c.path), ["/tools/web_search", "/tools/web_read_url", "/tools/web_screenshot"]);
  assert.deepEqual(calls[2].body, { url: "https://example.com", fullPage: true });
});

test("a missing key is refused before a call", async () => {
  delete process.env.AUTOMATIO_API_KEY;
  const none = createAutomatioActivities();
  await assert.rejects(new MockActivityEnvironment().run(none.automatioReadPage, { url: "u" }), /AUTOMATIO_API_KEY/);
  assert.equal(calls.length, 0);
});
