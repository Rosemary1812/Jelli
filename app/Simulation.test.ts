import { expect, test } from "nsh/test";
import { createSimulation, scenes } from "./simulation";

test("scenes start independently with no shared drafts or approval decisions", async () => {
  for (const scene of scenes) {
    const client = createSimulation(scene);
    await client.start();
    expect(client.draft("demo-main")).toBe("");
    client.saveDraft("demo-main", "本地草稿");
    expect((await client.snapshot("")).setup).toBe("ready");
  }
  const a = createSimulation("三个审批"), b = createSimulation("三个审批");
  const state = await a.snapshot("");
  await a.approve(state.selectedAgentId, state.approvals[0].id, false);
  expect((await a.snapshot("")).approvals.length).toBe(2);
  expect((await b.snapshot("")).approvals.length).toBe(3);
});

test("reconnecting restores pending approvals without opening real files", async () => {
  const client = createSimulation("审批断线");
  await client.start();
  const state = await client.snapshot("");
  expect(await client.snapshot("").then(() => false, () => true)).toBe(true);
  await client.start();
  await client.approve(state.selectedAgentId, state.approvals[0].id, true);
  expect((await client.snapshot("")).approvals.length).toBe(0);
  expect(await client.openMedia("/demo/report.pdf", false).then(() => false, () => true)).toBe(true);
});

test("roster changes target the chosen agent without switching or mutating earlier snapshots", async () => {
  const client = createSimulation("会话");
  const before = await client.snapshot("");
  const a = before.mainAgentId, b = "demo-helper";
  await client.renameAgent(b, "星星", "ray", "");
  expect((await client.snapshot(a)).settings.name).toBe(before.settings.name);
  expect((await client.snapshot(b)).settings.name).toBe("星星");
  expect(before.agents.find(agent => agent.id === b)?.name).toBe("阿青");
  expect(await client.renameAgent(b, before.settings.name, "ray", "").then(() => false, () => true)).toBe(true);
  await client.setMainAgent(b);
  expect((await client.snapshot(a)).selectedAgentId).toBe(a);
  expect((await client.snapshot("")).mainAgentId).toBe(b);
  expect((await client.snapshot("")).rosterId).toBe(a);
  expect(await client.deleteAgent(b).then(() => false, () => true)).toBe(true);
  await client.deleteAgent(a);
  expect((await client.snapshot("")).agents.length).toBe(1);
  expect(await client.setMainAgent(a).then(() => false, () => true)).toBe(true);
  expect((await client.workspaceSearch("水温")).length).toBe(0);
  const busy = createSimulation("执行中");
  expect(await busy.deleteAgent(b).then(() => false, () => true)).toBe(true);
});
