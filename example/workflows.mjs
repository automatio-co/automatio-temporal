import { proxyActivities } from "@temporalio/workflow";

const web = proxyActivities({ startToCloseTimeout: "2 minutes", retry: { maximumAttempts: 3 } });
const agent = proxyActivities({ startToCloseTimeout: "1 hour", heartbeatTimeout: "1 minute" });

/** Reads a page, then lets the agent write a short note about it. */
export async function pageNote(url) {
  const page = await web.automatioReadPage({ url });
  const task = await agent.automatioRunTask({
    goal: `Write one sentence that says what this page is about. Use only this text:\n\n${page.content.slice(0, 3000)}`,
  });
  return { title: page.title, note: task.result, credits: task.creditsSpent };
}
