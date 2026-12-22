import { Canvas, cleanup, reduceMotion, signal } from "nsh";
import type { Jelli } from "jelli/native";
import { c } from "./palette";
import { t } from "./i18n";

type MapById = Record<string, string>;
const running = (phase: string) => phase === "installing" || phase === "checking";

export function engineInstalls(client: typeof Jelli, rescan: () => void, report: (message: string) => void) {
  const phases = signal<MapById>({}), commands = signal<MapById>({});
  const sending = signal(false);
  let revision = 0, closed = false, timer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { closed = true; if (timer !== undefined) clearTimeout(timer); });

  async function refresh(loadCommands = false) {
    const request = ++revision;
    if (timer !== undefined) clearTimeout(timer);
    try {
      if (loadCommands) commands.set(JSON.parse(await client.engineInstallCommands()));
      const next: MapById = JSON.parse(await client.engineInstallStatus());
      if (closed || request !== revision) return;
      const finished = Object.keys(next).some(id => next[id] === "ready" && phases()[id] !== "ready");
      phases.set(next);
      if (finished) rescan();
      if (Object.values(next).some(running)) timer = setTimeout(() => { void refresh(); }, 350);
    } catch (e) {
      if (!closed && request === revision) report(String(e));
    }
  }

  async function press(id: string) {
    if (sending()) return;
    sending.set(true);
    try {
      if (running(phases()[id])) await client.cancelEngineInstall(id);
      else await client.installEngine(id);
    } catch (e) { if (!closed) report(String(e)); }
    finally {
      if (!closed) { await refresh(); sending.set(false); }
    }
  }
  function failure(id: string) {
    if (phases()[id] === "missing_tool") return t("缺少安装工具，请在终端配置后重试。", "Set up the package manager in your terminal and retry.");
    if (phases()[id] === "failed") return t("安装或检测失败。可在终端运行下方命令后重新扫描。", "Installation or detection failed. Run the command below in a terminal and rescan.");
    return "";
  }
  return { commands, refresh, press, sending, failure, busy: (id: string) => running(phases()[id]) };
}

export function InstallRing() {
  const angle = signal(0);
  if (!reduceMotion()) {
    const timer = setInterval(() => angle.set(Date.now() * Math.PI / 400), 1000 / 24);
    cleanup(() => clearInterval(timer));
  }
  return <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
    ctx.beginPath(); ctx.strokeStyle = c.text; ctx.lineWidth = 1.6; ctx.lineCap = "round";
    ctx.arc(8, 8, 6, angle(), angle() + Math.PI * 1.5); ctx.stroke();
  }} />;
}
