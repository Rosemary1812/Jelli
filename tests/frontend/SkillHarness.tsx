import { mount } from "nsh";
import { App } from "./JelliApp";
import { createSimulation } from "./simulation";

const client = createSimulation("会话");
client.agentSkills = async id => id === "demo-main" ? [
  { name: "sample", description: "Sample skill", reference: "$sample" },
  { name: "tides", description: "Forecast tides", reference: "$tides" },
  { name: "coastal-observation-and-tidal-forecast-review", description: "", reference: "$coastal-observation-and-tidal-forecast-review" },
] : [];

mount(() => App({ client, simulated: true }));
