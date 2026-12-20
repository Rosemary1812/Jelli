import { Canvas, computed, Path2D, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Button, Popover } from "nsh/base";
import { t } from "./i18n";
import { c, row } from "./palette";
import { allowsOnce, commandDetails, type Request } from "./approval";

const terminal = new Path2D("M3 4 L9 10 L3 16 M11 16 H18");
const chevron = new Path2D("M5 8 L10 13 L15 8");
function Icon(p: { menu?: boolean }) {
  return <Canvas style={{ width: 20, height: 20 }} draw={ctx => {
    ctx.strokeStyle = p.menu ? c.onAccent : c.text;
    ctx.lineWidth = 1.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(p.menu ? chevron : terminal);
  }} />;
}

export type Decision = "deny" | "once" | "session";
export function ApprovalQueue(p: {
  queue: { first?: Request; current: number; total: number }; width: number; disabled: boolean; focused?: string; task?: string;
  register?: (id: string, ref: ViewRef) => void;
  decide: (id: string, choice: Decision) => void;
}) {
  const narrow = signal(false);

  function Card(props: { request: Request }) {
    const request = () => props.request;
    const command = computed(() => commandDetails(request()));
    const menu = signal(false);
    const once = () => allowsOnce(request());
    const scoped = () => !!command() && request().method === "confirm" && request().options?.includes("acceptForSession");
    const choose = (choice: Decision) => {
      menu.set(false);
      if ((choice === "once" && !once()) || (choice === "session" && !scoped())) return;
      if (!p.disabled && request().id === p.queue.first?.id) p.decide(request().id, choice);
    };
    const question = () => !once() && !scoped() ? t("此请求无法批准", "Approval unavailable") : command()?.host ? t("允许访问此主机？", "Allow access to this host?")
      : command() ? t("允许运行这条命令？", "Allow this command?") : t("需要你确认", "Approval required");
    const scope = () => command()?.host ? t("本会话允许访问此主机", "Allow this host for this session")
      : t("本会话允许", "Allow for this session");
    const focus = { borderColor: c.muted, borderWidth: 1 };
    return <View ref={ref => p.register?.(request().id, ref)} focusable testID={`approval-card-${request().id}`}
      accessibilityLabel={question()} onLayout={e => narrow.set(e.bounds.size.width < 480)}
      style={{ width: "100%", maxWidth: p.width, alignSelf: "center", backgroundColor: c.card,
        borderColor: p.focused === request().id ? c.muted : c.line, borderWidth: 1, borderRadius: 19,
        paddingHorizontal: 16, paddingVertical: 13, gap: 12,
        flexDirection: narrow() ? "column" : "row", alignItems: narrow() ? "stretch" : "center" }}>
      <View style={{ ...row, gap: 13, flex: narrow() ? undefined : 1 }}>
        <If when={command()}><Icon /></If>
        <View style={{ flex: 1, gap: 5 }}>
          <View style={row}>
            <Text style={{ fontSize: 12, color: c.muted, flexShrink: 1 }}>{question()}</Text>
            <If when={p.queue.total > 1}>
              <Text testID="approval-progress" style={{ fontSize: 12, color: c.muted }}>{p.queue.current} / {p.queue.total}</Text>
            </If>
          </View>
          <If when={p.task}><Text style={{ fontSize: 12, color: c.muted, numberOfLines: 1 }}>{p.task}</Text></If>
          <If when={command()?.environment}><Text style={{ fontSize: 12, color: c.muted }}>{t("执行环境", "Environment")} · {command()?.environment}</Text></If>
          <Scroll style={{ maxHeight: 116 }} contentStyle={{ gap: 4 }}>
            <If when={command()?.host}><Text style={{ fontSize: 14, color: c.text }}>{command()?.host}</Text></If>
            <Text style={{ fontSize: command() ? 15 : 13, lineHeight: 20, color: c.text, fontFamily: command() ? "Menlo" : undefined }}>{command()?.command ?? request().detail}</Text>
            <If when={command()?.context}><Text style={{ fontSize: 12, lineHeight: 17, color: c.muted }}>{command()?.context}</Text></If>
          </Scroll>
        </View>
      </View>
      <View style={{ ...row, justifyContent: "flex-end", gap: 5, opacity: p.disabled ? 0.4 : 1 }}>
        <Button disabled={p.disabled} onPress={() => choose("deny")} focusVisibleStyle={focus} hoverStyle={{ backgroundColor: c.bubble }}
          style={{ borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8 }}>
          <Text style={{ fontSize: 13, color: c.muted }}>{request().options?.includes("cancel") && !request().options?.includes("decline") ? t("取消", "Cancel") : t("拒绝", "Deny")}</Text>
        </Button>
        <If when={once() || scoped()}><View style={{ ...row, gap: 0, borderRadius: 17, backgroundColor: c.accent }}>
          <If when={once()}><Button disabled={p.disabled} onPress={() => choose("once")} focusVisibleStyle={focus} hoverStyle={{ backgroundColor: c.accentHover }}
            style={{ borderRadius: 17, paddingHorizontal: 13, paddingVertical: 8 }}>
            <Text style={{ fontSize: 13, color: c.onAccent }}>{t("允许一次", "Allow once")}</Text>
          </Button></If>
          <If when={scoped()}>
            <If when={once()}><View style={{ width: 1, height: 15, backgroundColor: c.onAccent, opacity: 0.35 }} /></If>
            <Popover open={menu() && !p.disabled} onOpenChange={e => menu.set(e.open)}
              placement="top" align="end" offset={8} margin={8}
              trigger={<Button testID="approval-options" disabled={p.disabled} accessibilityLabel={t("更多审批选项", "More approval options")}
                style={{ ...row, gap: 0, padding: 6, borderRadius: 16 }} focusVisibleStyle={focus} hoverStyle={{ backgroundColor: c.accentHover }}>
                  <If when={!once()}><Text style={{ color: c.onAccent, paddingHorizontal: 6, fontSize: 13 }}>{scope()}</Text></If><Icon menu />
                </Button>}>
              <View style={{ padding: 4, borderRadius: 12, borderWidth: 1, borderColor: c.line, backgroundColor: c.card }}>
                <Button testID="approval-session" disabled={p.disabled} onPress={() => choose("session")}
                  style={{ padding: 9, borderRadius: 9 }} hoverStyle={{ backgroundColor: c.bubble }}>
                  <Text style={{ color: c.text, fontSize: 13 }}>{scope()}</Text>
                </Button>
              </View>
            </Popover>
          </If>
        </View></If>
      </View>
    </View>;
  }
  return <Each of={p.queue.first ? [p.queue.first] : []} key={a => a.id}>{a => <Card request={a()} />}</Each>;
}
