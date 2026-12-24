// Adapt the existing sample conversation to the two desktop-only calls used at startup.
import { createSimulation } from "./simulation";

export const Jelli = createSimulation("会话");
// Test-only catalogs: neither the app nor its public preview supplies placeholder skills.
Jelli.agentSkills = async id => id === "demo-main" ? [
  { name: "sample", description: "Sample skill", reference: "$sample" },
  { name: "tides", description: "Forecast tides", reference: "$tides" },
  { name: "coastal-observation-and-tidal-forecast-review", description: "", reference: "$coastal-observation-and-tidal-forecast-review" },
] : [];
Jelli.desktopSnapshot = async (id) => {
  const snapshot = await Jelli.snapshot(id);
  const count = snapshot.messages.length;
  return {
    snapshot, mode: "replace", start: 0, end: count, epoch: 1, localCount: count,
    context: [], reuseContext: false, reuseExchanges: false,
  };
};
Jelli.waitForChange = () => new Promise<number>(() => {});
