import { expect, test } from "nsh/test";
import { createSimulation } from "./simulation";

const rejected = (pending: Promise<unknown>) => pending.then(() => false, () => true);

test("task record remains read-only until an explicit follow-up targets its id", async () => {
  const client = createSimulation("事项记录");
  const before = await client.snapshot("demo-main");
  const task = before.tasks[0];
  const detail = await client.taskDetail("demo-main", task.id);
  expect(detail.task.id).toBe(task.id);
  expect(detail.messages.some(m => m.content.some(c => c.kind === "files"))).toBe(true);
  expect((await client.snapshot("demo-main")).tasks[0].revision).toBe(1);
  expect(await rejected(client.taskDetail("demo-main", "another-task"))).toBe(true);
  await client.continueTask("demo-main", task.id, "再核对北岸");
  expect((await client.taskDetail("demo-main", task.id)).messages.some(m => m.text === "再核对北岸")).toBe(true);
  expect((await client.snapshot("demo-main")).tasks[0].revision).toBe(2);
});

test("requests can be quoted and answered once without modifying a second simulation", async () => {
  const client = createSimulation("请示频道");
  const first = JSON.parse(await client.channelRead());
  const question = first.messages[0];
  expect((await client.snapshot("")).channelPending).toBe(1);
  const send = () => client.channelSend("answer", question.options[0], question.id, first.sequence);
  const result = JSON.parse(await send());
  expect(result.messages[0].answer).toBe(question.options[0]);
  expect(result.messages[1].reply_to).toBe(question.id);
  expect(result.messages[1].deliveries[0].agent_id).toBe(question.agent_id);
  expect(JSON.parse(await send())).toEqual(result);
  expect((await client.snapshot("")).channelPending).toBe(0);
  expect((await createSimulation("请示频道").snapshot("")).channelPending).toBe(1);
  await client.channelSetEnabled(false);
  expect(await rejected(client.channelRead())).toBe(true);
  await client.channelSetEnabled(true);
  expect(JSON.parse(await client.channelRead()).messages).toEqual(result.messages);
});

test("failed recovery allows a fresh session without losing history or accepting stale retries", async () => {
  const client = createSimulation("会话恢复");
  const before = await client.snapshot("");
  expect(before.mainStatus).toBe("error");
  const recover = (fresh: boolean) => client.recoverSession(before.selectedAgentId, before.piSession, fresh, false, "");
  expect(await rejected(recover(false))).toBe(true);
  await recover(true);
  const after = await client.snapshot("");
  expect(after.messages).toEqual(before.messages);
  expect(after.piSession === before.piSession).toBe(false);
  expect(after.mainStatus).toBe("idle");
  expect(await rejected(recover(true))).toBe(true);
});

test("session approval cannot affect another assistant's pending request", async () => {
  const client = createSimulation("跨会话审批");
  const first = await client.snapshot("");
  expect(first.approvalSessionCount).toBe(2);
  const request = first.approvals[0];
  expect(request.options.includes("acceptForSession")).toBe(true);
  expect(await rejected(client.approveForSession("demo-helper", request.id))).toBe(true);
  await client.approveForSession(first.selectedAgentId, request.id);
  expect((await client.snapshot("")).approvals.length).toBe(0);
  const other = await client.snapshot("demo-helper");
  expect(other.approvalSessionCount).toBe(1);
  await client.approve(other.selectedAgentId, other.approvals[0].id, false);
  expect((await client.snapshot("")).attention.length).toBe(0);
  const single = createSimulation("单个审批");
  expect(await rejected(single.approveForSession("demo-main", "approval-1"))).toBe(true);
});

test("retry updates the unsent message in place and cannot resend twice", async () => {
  const client = createSimulation("消息重试");
  const before = await client.snapshot("");
  const retry = () => client.resumeGuidance(before.selectedAgentId, before.messages[0].id);
  await retry();
  expect(await rejected(retry())).toBe(true);
  const after = await client.snapshot("");
  expect(before.messages[0].status).toBe("not_sent");
  expect(after.messages[0].status).toBe("sent");
  expect(after.messages.length).toBe(2);
});
