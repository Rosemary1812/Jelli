import { Image, Text } from "nsh";
import { agentMark, monochrome } from "./agent-marks";
import { c, dark } from "./palette";

export function AgentMark(p: { engine: string; size?: number }) {
  const size = p.size ?? 22;
  return <If when={agentMark(p.engine, dark())} else={
    <Text style={{ width: size, height: size, fontSize: size * 0.65, fontWeight: "700", color: c.text }}>
      {p.engine === "custom" ? "›_" : p.engine.slice(0, 2).toUpperCase()}
    </Text>
  }>{src => <Image src={src()} style={{ width: size, height: size, tintColor: monochrome.has(p.engine) ? c.text : undefined }} />}</If>;
}
