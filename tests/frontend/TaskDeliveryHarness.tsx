import { mount } from "nsh";
import { App } from "./JelliApp";
import { createSimulation } from "./simulation";

const client = createSimulation("执行中");
const snapshot = client.snapshot, taskDetail = client.taskDetail;
let delivery: Awaited<ReturnType<typeof client.snapshot>>["messages"][number] | undefined;
client.taskDetail = async (owner, id) => {
  const detail = await taskDetail(owner, id);
  if (delivery) return { ...detail, messages: [...detail.messages, delivery] };
  // The next snapshot delivers a file without completing or revising the task.
  const report = await createSimulation("事项记录").taskDetail(owner, id);
  delivery = { ...report.messages[0], id: "new-report", relatedAgentId: detail.task.assigneeId, text: "" };
  return detail;
};
client.snapshot = async id => {
  const view = await snapshot(id);
  return delivery ? { ...view, sequence: view.sequence + 1, receivedFiles: [delivery] } : view;
};

mount(() => App({ client, simulated: true }));
