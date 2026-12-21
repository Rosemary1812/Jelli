import { expect, test } from "nsh/test";
import { createSimulation } from "./simulation";
import { createChannel } from "./channel-state";

const data = (sequence: number) => JSON.stringify({ sequence, messages: [], busy: false, error: "" });

test("channel preserves the draft context on new arrivals and retries the same request after reconnect", async () => {
  const client = createSimulation("会话");
  client.saveDraft("demo-main", "单聊草稿");
  let seq = 5;
  const calls: string[][] = [];
  client.channelRead = async () => data(seq);
  client.channelSend = async (id, text, quote, visible) => {
    calls.push([id, text, quote, String(visible)]);
    if (calls.length === 1) throw new Error("断线");
    return data(8);
  };
  const first = createChannel(client);
  await first.open();
  first.edit("一起", "q1");
  seq = 7;
  await first.refresh(seq);
  first.edit("一起换到稳定版");
  await first.send();
  expect(first.error().includes("断线")).toBe(true);
  const second = createChannel(client);
  await second.open();
  await second.send();
  expect(calls[0]).toEqual([calls[0][0], "一起换到稳定版", "q1", "5"]);
  expect(calls[1]).toEqual(calls[0]);
  expect(second.draft().text).toBe("");
  expect(client.draft("demo-main")).toBe("单聊草稿");
});

test("late channel reads cannot undo a send or erase newer edits", async () => {
  const client = createSimulation("会话");
  client.channelRead = async () => data(3);
  client.channelSend = async () => data(5);
  const ch = createChannel(client);
  await ch.open();
  ch.edit("不用指定收件人");
  const pending = ch.send();
  ch.edit("下一句话");
  await pending;
  await ch.refresh();
  expect(ch.draft().text).toBe("下一句话");
  expect(ch.state()?.sequence).toBe(5);
});

test("channel confirms the exact pending workspace request using its original owner", async () => {
  const client = createSimulation("会话");
  const approval = { id: "approve-1", owner: "main-channel", detail: "新建任务" };
  const received: string[] = [];
  client.channelRead = async () => JSON.stringify({
    sequence: received.length + 1, messages: [], approvals: received.length ? [] : [approval], busy: true, error: "",
  });
  client.approve = async (owner, id, yes) => { received.push(owner, id, String(yes)); };
  const ch = createChannel(client);
  await ch.open();
  const item = ch.state()!.approvals![0];
  await Promise.all([ch.decide(item, false), ch.decide(item, false)]);
  expect(received).toEqual(["main-channel", "approve-1", "false"]);
  expect(ch.state()!.approvals).toEqual([]);
});

test("a newer revision during a pending channel read gets applied without an extra poll", async () => {
  const client = createSimulation("会话");
  let release!: (value: string) => void;
  let calls = 0;
  client.channelRead = () => ++calls === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve(data(8));
  const ch = createChannel(client);
  const pending = ch.open();
  const refresh = ch.refresh(8);
  release(data(7));
  await Promise.all([pending, refresh]);
  expect(ch.state()?.sequence).toBe(8);
  expect(calls).toBe(2);
});

test("a pending read covering all queued workspace changes is reused", async () => {
  const client = createSimulation("会话");
  let calls = 0;
  client.channelRead = async () => { calls++; return data(9); };
  const ch = createChannel(client);
  await Promise.all([ch.open(), ch.refresh(7), ch.refresh(8), ch.refresh(9)]);
  expect(ch.state()?.sequence).toBe(9);
  expect(calls).toBe(1);
});
