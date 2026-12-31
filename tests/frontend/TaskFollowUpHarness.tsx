import { mount } from "nsh";
import { App } from "./JelliApp";
import { createSimulation } from "./simulation";

const client = createSimulation("事项记录");
const { taskDetail, continueTask } = client;
// Hold the response until the detail is reopened, independent of machine speed.
let resume: (() => void) | undefined;
client.continueTask = async (...args) => {
  await new Promise<void>(resolve => { resume = resolve; });
  return continueTask(...args);
};
client.taskDetail = async (...args) => {
  const detail = await taskDetail(...args);
  resume?.();
  resume = undefined;
  return detail;
};

mount(() => App({ client, simulated: true }));
