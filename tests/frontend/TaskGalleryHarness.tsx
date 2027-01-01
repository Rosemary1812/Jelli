import { mount, signal, Text } from "nsh";
import media from "./task-media.json";
import { App } from "./JelliApp";
import { createSimulation } from "./simulation";

const client = createSimulation("事项记录");
const snapshot = client.snapshot;
const opened = signal("");
client.snapshot = async id => {
  const view = await snapshot(id);
  const task = view.tasks[0];
  const detail = await client.taskDetail(view.selectedAgentId, task.id);
  const report = detail.messages[0];
  const images = ["chart.png", "trend.gif"].map(name => ({
    id: name, name, kind: "image", path: media.directory + "/" + name, size: 512,
  }));
  const delivery = { ...report, relatedAgentId: task.assigneeId,
    content: [...report.content, { ...report.content[0], id: "images", data: JSON.stringify({ files: images }) }] };
  return { ...view, receivedFiles: [delivery, delivery] };
};
client.openMedia = async (path, reveal) => { opened.set(JSON.stringify([path, reveal])); };

mount(() => <><App client={client} simulated /><Text>{opened()}</Text></>);
