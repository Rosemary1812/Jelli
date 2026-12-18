import { cleanup, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import icon from "./assets/icon.png";
import { Avatar } from "./Avatar";
import { avatarLabels, type AvatarState } from "./avatar-state";
import { BubbleBody, bubbleStyle } from "./ChatBubble";
import { TaskCard } from "./TaskCard";
import { Files } from "./Media";
import { GenUI } from "./GenUI";
import { c, dark, row } from "./palette";

const scenes = ["会话", "头像", "任务委派", "文件", "交互页面"] as const;
const states = Object.keys(avatarLabels) as AvatarState[];
const sequence: AvatarState[] = ["sending", "queued", "thinking", "responding", "responding", "idle"];
const replies: Record<AvatarState, string> = {
  idle: "已整理好 **3 个站点** 的水温记录，平均值为 **18.6 °C**。",
  sending: "", queued: "", thinking: "", responding: "已整理好 **3 个站点** 的水温记录，",
  waiting: "需要你确认后才能读取观测记录。", failed: "连接已断开，未能读取记录。",
  interrupted: "已停止读取。", working: "已交给阿青汇总，稍后带回结果。",
};
const labels = ["执行中", "需要确认", "已完成", "执行失败", "已停止"] as const;

function Choice(p: { id: string; label: string; active?: boolean; press: () => void }) {
  return <Button testID={`scene-${p.id}`} onPress={p.press} hoverStyle={{ backgroundColor: p.active ? c.accent : c.bubble }}
    style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 9, backgroundColor: p.active ? c.accent : c.card }}>
    <Text style={{ fontSize: 12, color: p.active ? "#ffffff" : c.text }}>{p.label}</Text>
  </Button>;
}

function Assignment() {
  const detail = signal("");
  const status = signal<typeof labels[number]>("需要确认");
  return <View style={{ gap: 12 }}>
    <View style={{ ...row, flexWrap: "wrap" }}>
      <Each of={[...labels]}>{label => <Choice id={label()} label={label()} active={status() === label()} press={() => { detail.set(""); status.set(label()); }} />}</Each>
    </View>
    <View style={{ ...row }}>
      <Avatar size={36} state="idle" /><Text style={{ fontSize: 13, color: c.text }}>小满</Text>
      <Text style={{ fontSize: 12, color: c.muted }}>委派给 →</Text>
      <Avatar size={36} mascot="ray" state={status() === "需要确认" ? "waiting" : status() === "执行中" ? "working" : status() === "执行失败" ? "failed" : status() === "已停止" ? "interrupted" : "idle"} />
      <Text style={{ fontSize: 13, color: c.text }}>阿青</Text>
    </View>
    <TaskCard id="demo" title="汇总沿岸水温记录" agent="阿青"
      status={status() === "需要确认" ? "需要你确认" : status() === "执行中" ? "正在处理" : status()}
      openTask={() => detail.set("按站点计算平均水温，并返回汇总报告。")}
      openAgent={() => detail.set("阿青 · 负责清洗与整理观测数据")}
      actions={status() === "需要确认"
        ? [{ id: "approval", label: "查看审批 · 读取观测记录", press: () => detail.set("请求读取观测记录.csv，仅本次有效。") }]
        : status() === "已完成"
          ? [{ id: "report", label: "预览 水温汇总.pdf", press: () => detail.set("三个站点的平均水温为 18.6 °C。") }]
          : []} />
    <If when={detail()}><Text style={{ color: c.muted, fontSize: 13 }}>{detail()}</Text></If>
    <View style={{ gap: 6 }}>
      <If when={status() === "需要确认"}>
        <Text style={{ color: c.text, fontSize: 13 }}>允许读取观测记录.csv？</Text>
        <View style={row}>
          <Choice id="allow" label="允许" active press={() => { detail.set(""); status.set("执行中"); }} />
          <Choice id="deny" label="拒绝" press={() => { detail.set(""); status.set("已停止"); }} />
        </View>
      </If>
      <If when={status() === "执行失败"}>
        <Text style={{ color: dark() ? "#e89c90" : "#a4463c", fontSize: 13 }}>文件不存在，无法读取。</Text>
        <Choice id="retry" label="重试" press={() => { detail.set(""); status.set("执行中"); }} />
      </If>
      <If when={status() === "已完成"}><Text style={{ color: c.text, fontSize: 13 }}>已返回水温汇总.pdf</Text></If>
    </View>
  </View>;
}

export function DebugScenes() {
  const scene = signal<typeof scenes[number]>("会话"), state = signal<AvatarState>("thinking");
  const playing = signal(false), narrow = signal(false), large = signal(false), still = signal(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  const step = signal(0);
  function pause() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    playing.set(false);
  }
  cleanup(pause);
  function select(next: AvatarState) {
    pause();
    step.set(0);
    state.set(next);
  }
  function play() {
    if (playing()) { pause(); return; }
    playing.set(true);
    state.set(sequence[step()]);
    timer = setInterval(() => {
      step.set(step() + 1);
      state.set(sequence[step()]);
      if (step() === sequence.length - 1) { pause(); step.set(0); }
    }, 850);
  }
  const page = () => ({
    id: "debug-budget", agentId: "preview", session: "preview", kind: "ui", version: 1,
    data: JSON.stringify({ title: "沿岸观测 · 三站点水温", revision: 1, submitted_id: "preview", state: {},
      html: "<h3>水温记录</h3><p>北岸　18.4 °C</p><p>东湾　19.2 °C</p><p>南港　18.2 °C</p>" }),
  });
  return <View style={{ gap: 14 }}>
    <View style={{ ...row, flexWrap: "wrap" }}>
      <Each of={[...scenes]}>{name => <Choice id={name()} label={name()} active={scene() === name()} press={() => { pause(); scene.set(name()); }} />}</Each>
    </View>
    <View style={{ ...row, flexWrap: "wrap" }}>
      <Choice id="width" label="窄屏" active={narrow()} press={() => narrow.set(!narrow())} />
      <If when={scene() === "会话"}><Choice id="size" label="大字号" active={large()} press={() => large.set(!large())} /></If>
      <If when={scene() === "头像" || scene() === "会话"}>
        <Choice id="still" label="静态头像" active={still()} press={() => still.set(!still())} />
      </If>
      <Text style={{ fontSize: 12, color: c.muted }}>模拟数据 · 不执行真实操作</Text>
    </View>
    <If when={scene() === "头像" || scene() === "会话"}>
      <View style={{ ...row, flexWrap: "wrap", gap: 6 }}>
        <Each of={states}>{item => <Choice id={item()} label={avatarLabels[item()]} active={state() === item()} press={() => select(item())} />}</Each>
      </View>
    </If>
    <View style={{ width: narrow() ? 360 : "100%", maxWidth: "100%", padding: 16, gap: 14, borderWidth: 1, borderColor: c.line, borderRadius: 16, backgroundColor: c.paper }}>
      <If when={scene() === "会话"}>
        <View style={row}>
          <Avatar id="debug-chat" size={52} state={state()} static={still()} />
          <Text style={{ flex: 1, fontSize: 13, color: c.text }}>{avatarLabels[state()]}</Text>
          <Choice id="play" label={playing() ? "暂停" : step() ? "继续" : "播放回复"} press={play} />
        </View>
        <View style={{ alignSelf: "flex-end", ...bubbleStyle(true) }}>
          <BubbleBody user text="帮我汇总沿岸站点的水温。" size={large() ? 19 : 15} streaming={false} />
        </View>
        <If when={state() !== "sending" && state() !== "queued"}>
          <View style={{ alignSelf: "flex-start", ...bubbleStyle(false) }}>
            <BubbleBody user={false} text={step() === 3 ? "已整理好" : replies[state()]} size={large() ? 19 : 15} streaming={state() === "responding"} />
          </View>
        </If>
      </If>
      <If when={scene() === "头像"}>
        <View style={{ alignItems: "center", gap: 10 }}>
          <Avatar id="debug-avatar" size={140} state={state()} static={still()} />
          <Text style={{ color: c.text, fontSize: 14 }}>{avatarLabels[state()]}</Text>
        </View>
      </If>
      <If when={scene() === "任务委派"}><Assignment /></If>
      <If when={scene() === "文件"}>
        <Files readOnly files={[
          { id: "demo-pdf", name: "水温汇总.pdf", size: 1860000, kind: "file", path: "/nonexistent/summary.pdf" },
          { id: "demo-csv", name: "沿岸观测记录—三站点历史数据对照与异常备注（最终修订版）.csv", size: 38042, kind: "file", path: "/nonexistent/table.csv" },
          { id: "demo-image", name: "水族馆.png", size: 126007, kind: "image", path: icon.url },
          { id: "demo-missing", name: "已移除的站点图.png", size: 880400, kind: "image", path: "/nonexistent/station.png" },
        ]} />
      </If>
      <If when={scene() === "交互页面"}><GenUI content={page} /></If>
    </View>
  </View>;
}
