import { signal, Scroll, Text, View, type ContextMenuEvent } from "nsh";
import { Button, Dialog } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import type { Agent } from "personal/native";
import { t, localizeError } from "./i18n";
import { c, row } from "./palette";

export type AgentChange = { kind: "delete" | "main"; target: Agent; main: Agent };

export function showAgentMenu(e: ContextMenuEvent, a: Agent, options: {
  main: Agent; agents: Agent[]; pinned: boolean; unread: boolean; ready: boolean;
  mark: () => void; pin: () => void; edit: () => void;
  confirm: (change: AgentChange) => void; fail: (reason: string) => void;
}) {
  const { main, agents, pinned, unread, ready, mark, pin, edit, confirm, fail } = options;
  const change = (target: Agent) => confirm({ kind: "main", main, target });
  const others = agents.filter(agent => agent.id !== main.id);
  const items: MenuItem[] = [
    { label: unread ? t("标为已读", "Mark as read") : t("标为未读", "Mark as unread"), disabled: !ready, onSelect: mark },
    { label: pinned ? t("取消置顶", "Unpin") : t("置顶", "Pin"), disabled: !ready, onSelect: pin },
    { type: "separator" },
    { label: t("编辑 Agent…", "Edit agent…"), onSelect: edit },
  ];
  if (a.id === main.id) {
    items.push(others.length ? {
      label: t("更换主 Agent", "Change main agent"),
      submenu: others.map(agent => ({ label: agent.name, onSelect: () => change(agent) })),
    } : { label: t("暂无其他 Agent 可更换", "No other agents available"), disabled: true });
  } else {
    items.push({ label: t("设为主 Agent…", "Set as main agent…"), onSelect: () => change(a) },
      { type: "separator" },
      { label: t("删除 Agent…", "Delete agent…"), destructive: true, onSelect: () => confirm({ kind: "delete", main, target: a }) });
  }
  void Menu.popup(items, e.pagePosition).catch(reason => fail(String(reason)));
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
    : t(`「${target.name}」将接替「${main.name}」，成为默认助手并负责请示频道的协调。两者的聊天、记忆、任务归属和置顶顺序保持不变。`,
        `“${target.name}” will replace “${main.name}” as the default assistant and coordinate Requests. Chats, memories, task owners and pins stay the same.`);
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
    <If when={error()}><Scroll style={{ maxHeight: 90 }}><Text style={{ fontSize: 13, color: "#c3554c" }}>{error()}</Text></Scroll></If>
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
