import { Canvas, Path2D } from "nsh";
import { agentMarks } from "./agent-marks";
import { dark } from "./palette";

export function AgentMark(p: { engine: string; size?: number }) {
  const size = p.size ?? 22;
  return <Canvas style={{ width: size, height: size }} draw={ctx => {
    const mark = agentMarks[p.engine];
    ctx.scale(size / 24, size / 24);
    ctx.fillStyle = mark?.color ?? (dark() ? "#dddddf" : "#454653");
    if (mark) ctx.fill(new Path2D(mark.path));
    else {
      ctx.font = "bold 16px sans-serif";
      ctx.fillText(p.engine === "custom" ? "›_" : p.engine.slice(0, 2).toUpperCase(), 0, 18);
    }
  }} />;
}
