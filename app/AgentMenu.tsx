import { Canvas, Path2D, signal, Scroll, Text, View, type JSX } from "nsh";
import { Button, ContextMenu, Dialog, MenuItem, MenuSeparator, Submenu } from "nsh/base";
import type { Agent } from "jelli/native";
import { t, localizeError } from "./i18n";
import { c, dark, row } from "./palette";

export type AgentChange = { kind: "delete" | "main"; target: Agent; main: Agent };

const paths = {
  unread: "M12.5 8.5Q12.5 11 14 12H2Q3.5 10.5 3.5 8V7A4.5 4.5 0 0 1 8 2.5M6.5 14Q8 16 9.5 14",
  read: "M3.5 7A4.5 4.5 0 0 1 12.5 7V8Q12.5 10.5 14 12H2Q3.5 10.5 3.5 8ZM6.5 14Q8 16 9.5 14",
  pin: "M9.5 2L14 6.5L12 7L9 10L8 13L3 8L6 7L9 4ZM5.5 10.5L1.5 14.5",
  edit: "M2 14L2.7 10.5L11 2.2Q11.8 1.4 12.6 2.2L14 3.6Q14.7 4.3 14 5L5.5 13.3ZM9.5 3.7L12.3 6.5",
  main: "M8 1.5L10 5.6L14.5 6.2L11.25 9.4L12 14L8 11.8L4 14L4.75 9.4L1.5 6.2L6 5.6Z",
  delete: "M2 4H14M6 4V2H10V4M3.5 4L4 13Q4 14 5 14H11Q12 14 12 13L12.5 4M6.5 7V11M9.5 7V11",
  next: "M6 4L10 8L6 12",
};

function Glyph(p: { icon: keyof typeof paths }) {
  return <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
    ctx.strokeStyle = p.icon === "delete" ? danger() : c.muted;
    ctx.lineWidth = 1.25;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(new Path2D(paths[p.icon]));
    if (p.icon === "unread") {
      ctx.fillStyle = c.muted;
      ctx.beginPath();
      ctx.arc(12, 4, 2.2, 0, 2 * Math.PI);
      ctx.fill();
    }
  }} />;
}

const danger = () => dark() ? "#ff777a" : "#e52e38";
const itemStyle = { ...row, height: 34, gap: 9, paddingHorizontal: 10, borderRadius: 10 };
const highlight = () => ({ backgroundColor: dark() ? c.line : "#f3f3f3" });

function Item(p: { label: string; icon?: keyof typeof paths; disabled?: boolean; select: () => void; testID?: string }) {
  return <MenuItem testID={p.testID} accessibilityLabel={p.label} disabled={p.disabled} onSelect={p.select}
    style={itemStyle} hoverStyle={highlight()} focusVisibleStyle={highlight()} activeStyle={highlight()} disabledStyle={{ opacity: 0.45 }}>
    <If when={p.icon}>{icon => <Glyph icon={icon()} />}</If>
    <Text style={{ fontSize: 13.5, color: p.icon === "delete" ? danger() : c.text, flexShrink: 1, numberOfLines: 1 }}>{p.label}</Text>
  </MenuItem>;
}

function Divider() {
  return <MenuSeparator style={{ height: 1, marginVertical: 5, marginHorizontal: 8, backgroundColor: c.line }} />;
}

export function AgentMenu(p: { trigger: JSX.Element; disabled: boolean; onOpen: () => void; children: JSX.Element }) {
  return <ContextMenu trigger={p.trigger} onOpenChange={e => { if (e.open) p.onOpen(); }} disabled={p.disabled} margin={8}
    popupStyle={{ minWidth: 200, padding: 5, borderRadius: 16, borderWidth: 1, borderColor: c.line,
      backgroundColor: c.card, boxShadow: "0 4px 12px rgba(0,0,0,0.10)" }}>
    {p.children}
  </ContextMenu>;
}

export function AgentActions(p: { options: () => {
  target: Agent; main: Agent; agents: Agent[]; pinned: boolean; unread: boolean; ready: boolean;
  mark: () => void; pin: () => void; edit: () => void; confirm: (change: AgentChange) => void;
} }) {
  const { target, main, agents, pinned, unread, ready, mark, pin, edit, confirm } = p.options();
  const change = (target: Agent) => confirm({ kind: "main", main, target });
  const others = agents.filter(agent => agent.id !== main.id);
  return <>
    <Item testID="agent-menu" icon={unread ? "read" : "unread"} disabled={!ready} select={mark}
      label={unread ? t("标为已读", "Mark as read") : t("标为未读", "Mark as unread")} />
    <If when={target.id !== main.id}>
      <Item icon="pin" disabled={!ready} select={pin} label={pinned ? t("取消置顶", "Unpin") : t("置顶", "Pin")} />
    </If>
    <Divider />
    <Item icon="edit" select={edit} label={t("编辑 Agent…", "Edit agent…")} />
    <If when={target.id === main.id} else={<>
      <Item icon="main" label={t("设为主 Agent…", "Set as main agent…")} select={() => change(target)} />
      <Divider />
      <Item icon="delete" label={t("删除 Agent…", "Delete agent…")} select={() => confirm({ kind: "delete", main, target })} />
    </>}>
      <Submenu disabled={!others.length} offset={4} trigger={<View style={{ ...itemStyle, opacity: others.length ? 1 : 0.45 }}
        hoverStyle={highlight()} focusVisibleStyle={highlight()} activeStyle={highlight()}>
        <Glyph icon="main" />
        <Text style={{ color: c.text, fontSize: 13.5, flexGrow: 1 }}>{others.length ? t("更换主 Agent", "Change main agent") : t("暂无其他 Agent 可更换", "No other agents available")}</Text>
        <If when={others.length}><Glyph icon="next" /></If>
      </View>}>
        <Each of={others} key={agent => agent.id}>{agent => <Item label={agent().name} select={() => change(agent())} />}</Each>
      </Submenu>
    </If>
  </>;
}

export function AgentConfirmation(p: {
  change: AgentChange; viewport: { width: number; height: number };
  apply: () => Promise<void>; close: () => void; inspect: () => void;
}) {
  const { target, main, kind } = p.change;
  const deleting = kind === "delete";
  const saving = signal(false), error = signal("");
  const title = deleting ? t(`删除「${target.name}」？`, `Delete “${target.name}”?`) : t("更换主 Agent？", "Change main agent?");
  const detail = deleting
    ? t("将移除这个 Agent 的聊天、记忆、计划和关联事项记录，应用内无法恢复。磁盘文件、共享项目和其他 Agent 的对话会保留。",
        "This removes the agent’s chats, memory, schedules and related task records. You cannot undo this in Jelli. Files on disk, shared projects and other agents’ chats are kept.")
    : t(`「${target.name}」将接替「${main.name}」，成为默认助手并负责请示频道的协调。原主 Agent 将回到列表。聊天、记忆和任务归属保持不变。`,
        `“${target.name}” will replace “${main.name}” as the default assistant and coordinate Requests. The previous main agent returns to the list. Chats, memories and task owners stay the same.`);
  const width = () => Math.min(390, p.viewport.width - 32);
  async function apply() {
    if (saving()) return;
    saving.set(true);
    try { await p.apply(); p.close(); }
    catch (e) { error.set(localizeError(e instanceof Error ? e.message : String(e))); }
    finally { saving.set(false); }
  }
  return <Dialog testID="agent-confirm" accessibilityLabel={title} closeOnEscape={!saving()}
    onOpenChange={event => { if (!event.open && !saving()) p.close(); }}
    backdropStyle={{ backgroundColor: "#00000030" }}
    style={{ position: "absolute", width: width(), left: (p.viewport.width - width()) / 2,
      top: Math.max(12, (p.viewport.height - (error() ? 264 : 194)) / 2), padding: 20, gap: 14, borderRadius: 18, backgroundColor: c.card }}>
    <Text style={{ fontSize: 17, fontWeight: "600", color: c.text, numberOfLines: 2 }}>{title}</Text>
    <Text style={{ fontSize: 14, lineHeight: 20, color: c.muted }}>{detail}</Text>
    <If when={error()}><Scroll style={{ maxHeight: 90, marginRight: -20 }} contentStyle={{ paddingRight: 20 }}><Text style={{ fontSize: 13, color: "#c3554c" }}>{error()}</Text></Scroll></If>
    <View style={{ ...row, gap: 8, justifyContent: "flex-end" }}>
      <Button ref={ref => ref.focus()} accessibilityLabel={t("取消", "Cancel")} disabled={saving()} onPress={p.close} focusVisibleStyle={{ borderColor: c.accent }}
        style={{ paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1, borderColor: "transparent", borderRadius: 16, backgroundColor: c.bubble }}>
        <Text style={{ color: c.text, fontSize: 13 }}>{t("取消", "Cancel")}</Text>
      </Button>
      <If when={error() && deleting}><Button disabled={saving()} onPress={p.inspect}>
        <Text style={{ color: c.accent, fontSize: 13 }}>{t("查看 Agent", "View agent")}</Text>
      </Button></If>
      <Button testID="agent-confirm-apply" disabled={saving()} onPress={() => { void apply(); }}
        style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: deleting ? "#bf413b" : c.accent }}>
        <Text style={{ color: deleting ? "#ffffff" : c.onAccent, fontSize: 13 }}>{deleting ? t("删除", "Delete") : t("确认更换", "Confirm change")}</Text>
      </Button>
    </View>
  </Dialog>;
}
