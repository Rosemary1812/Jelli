import { reduceMotion, Text, View, type ViewStyle } from "nsh";
import { t } from "./i18n";
import { Button, Input, Select, Switch } from "nsh/base";
import { ActionTip, keys } from "./Shortcuts";
import { c, dark, row } from "./palette";

export function settingsTransition(property: string, duration = 95): ViewStyle {
  return reduceMotion() ? {} : {
    transitionProperty: property, transitionDuration: duration, transitionTimingFunction: "ease-out",
  };
}

export function SettingChoice(p: {
  id: string; label: string; value: string; disabled: boolean; first?: boolean;
  items: { value: string; title: string }[]; change: (value: string) => void;
}) {
  return <View style={{ ...row, minHeight: 56, paddingVertical: 10, paddingHorizontal: 16,
    borderTopWidth: p.first ? 0 : 1, borderColor: c.line }}>
    <Text style={{ flex: 1, fontSize: 14, fontWeight: "500", color: c.text }}>{p.label}</Text>
    <Select testID={p.id} accessibilityLabel={p.label} items={p.items} value={p.value} disabled={p.disabled}
      onChange={e => { if (e.value !== null && e.value !== p.value) p.change(e.value); }}
      popupStartingStyle={reduceMotion() ? undefined : { transform: [{ translateY: -4 }] }}
      popupEndingStyle={reduceMotion() ? undefined : { transform: [{ translateY: -4 }] }}
      popupStyle={{ ...settingsTransition("transform", 130), width: 158, padding: 4, backgroundColor: c.card, borderColor: c.line, borderWidth: 1, borderRadius: 9 }}
      itemStyle={{ paddingHorizontal: 10, paddingVertical: 7, color: c.text, fontSize: 13 }}
      trigger={<View style={{ ...row, width: 148, height: 32, paddingHorizontal: 10, borderRadius: 7,
        borderWidth: 1, borderColor: dark() ? "#575757" : "#d4d4d8", opacity: p.disabled ? 0.55 : 1 }}>
        <Text style={{ flex: 1, fontSize: 13, color: c.text }}>{p.items.find(item => item.value === p.value)?.title ?? t("未读取", "Not loaded")}</Text>
        <Text style={{ color: c.muted, fontSize: 14 }}>⌄</Text>
      </View>} />
  </View>;
}

export function SettingButton(p: { feedback?: boolean; label: string; onPress: () => void; selected?: boolean; disabled?: boolean; text?: string; id?: string; closesPanel?: boolean }) {
  return <Button testID={p.id} accessibilityLabel={p.label} disabled={p.disabled} onPress={p.onPress}
    tooltip={p.closesPanel ? <ActionTip label={p.label} shortcut={keys.close} onEscape={p.onPress} /> : undefined}
    activeStyle={p.feedback && !p.disabled ? { backgroundColor: c.selected } : undefined}
    style={{ ...(p.feedback ? settingsTransition("background-color") : {}), borderRadius: 7, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: p.selected ? c.bubble : "transparent", opacity: p.disabled ? 0.55 : 1 }}
    hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderColor: c.accent, borderWidth: 1 }}>
    <Text style={{ fontSize: 13, fontWeight: p.selected ? "600" : "400", color: p.selected ? c.text : c.accent }}>{p.text ?? p.label}</Text>
  </Button>;
}

export function SettingField(p: { label: string; value: string; change: (value: string) => void; placeholder?: string }) {
  return <View style={{ gap: 4 }}>
    <Text style={{ fontSize: 12, color: c.muted }}>{p.label}</Text>
    <Input accessibilityLabel={p.label} value={p.value} onChange={e => p.change(e.value)} placeholder={p.placeholder}
      style={{ height: 34, color: c.text, backgroundColor: c.bubble, paddingHorizontal: 10, borderRadius: 7, fontSize: 13 }} />
  </View>;
}

export function Note(p: { text: string; error?: boolean }) {
  return <View selectable><Text style={{ fontSize: 13, lineHeight: 19, color: p.error ? "#bc5749" : c.muted }}>{p.text}</Text></View>;
}

export function SettingSwitch(p: { feedback?: boolean; id: string; label: string; checked: boolean; disabled: boolean; change: (checked: boolean) => void }) {
  return <Switch testID={p.id} accessibilityLabel={p.label}
    checked={p.checked} disabled={p.disabled} onChange={e => p.change(e.checked)}
    hitSlop={5} style={{ padding: 2, borderRadius: 12 }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
    trackStyle={{ ...(p.feedback ? settingsTransition("background-color") : {}), width: 32, height: 20, borderRadius: 10, backgroundColor: p.checked ? "#187ff8" : dark() ? "#63666d" : "#dedede" }}
    thumbStyle={{ position: "absolute", top: 2, left: 2,
      ...(p.feedback ? { ...settingsTransition("transform"), transform: [{ translateX: p.checked ? 12 : 0 }] } : { left: p.checked ? 14 : 2 }),
      width: 16, height: 16, borderRadius: 8, backgroundColor: "#ffffff", boxShadow: "0 0.5px 1.6px rgba(0,0,0,0.12)" }} />;
}
