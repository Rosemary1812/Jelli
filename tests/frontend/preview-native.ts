// Adapt the existing sample conversation to the two desktop-only calls used at startup.
import { createSimulation } from "./simulation";

export const Jelli = createSimulation("会话");
Jelli.desktopSnapshot = async (id) => {
  const snapshot = await Jelli.snapshot(id);
  const count = snapshot.messages.length;
  return {
    snapshot, mode: "replace", start: 0, end: count, epoch: 1, localCount: count,
    context: [], reuseContext: false, reuseExchanges: false,
  };
};
Jelli.waitForChange = () => new Promise<number>(() => {});
