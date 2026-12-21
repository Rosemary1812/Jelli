import { t, localizeError } from "./i18n";
import { Canvas, Path2D, computed, openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Input, Tooltip } from "nsh/base";
import { Menu } from "nsh/desktop";
import type { Personal } from "personal/native";
import { agentFiles, fileType, groupedFiles, type LibraryItem, type LibraryState } from "./library-data";
import { dark, profile } from "./palette";

const well = () => dark() ? "#ffffff16" : "#1c1c1c0f";
const paths = {
  search: "M14 8a6 6 0 1 1-12 0a6 6 0 1 1 12 0 M12.5 12.5l5.5 5.5",
  filter: "M4 5h12 M7 10h6 M9 15h2",
  pr: "M5 7v6 M7 5a2 2 0 1 1-4 0a2 2 0 1 1 4 0 M7 15a2 2 0 1 1-4 0a2 2 0 1 1 4 0 M17 15a2 2 0 1 1-4 0a2 2 0 1 1 4 0 M15 13V8q0-3-3-3h-2 M12 3l-2 2 2 2",
};
function Icon(p: { name: keyof typeof paths }) {
  return <Canvas style={{ width: 20, height: 20 }} draw={cx => {
    cx.strokeStyle = p.name === "pr" ? (dark() ? "#7bc49e" : "#28825a") : profile.muted;
    cx.lineWidth = 1.4; cx.lineCap = "round"; cx.lineJoin = "round";
    cx.stroke(new Path2D(paths[p.name]));
  }} />;
}

export type Filter = "all" | "file" | "image" | "pr";
export function LibraryFilter(p: { value: Filter; onChange: (value: Filter) => void }) {
  const options = () => ({ all: t("全部", "All"), file: t("其他文件", "Other files"), image: t("图片", "Images"), pr: "PR" });
  return <Button testID="library-filter" accessibilityLabel={t("筛选", "Filter") + " · " + options()[p.value]}
    onPress={() => void Menu.popup((Object.keys(options()) as Filter[]).map(key => ({
      label: options()[key], checked: key === p.value, onSelect: () => p.onChange(key),
    })))}
    hoverStyle={{ backgroundColor: well() }}
    style={{ position: "absolute", right: 5, top: 0, height: 27, width: 27, alignItems: "center", justifyContent: "center",
      borderRadius: 14, backgroundColor: p.value === "all" ? "transparent" : well() }}>
    <Icon name="filter" />
  </Button>;
}

function category(item: LibraryItem) {
  if ("pr" in item) return "pr";
  return item.file.kind === "image" || /\.svg$/i.test(item.file.name) ? "image" : "file";
}
function tint(item: LibraryItem) {
  if ("pr" in item) return "transparent";
  if (category(item) === "image") return "#9c77cb";
  if (/\.pdf$/i.test(item.file.name)) return "#ff3446";
  if (/\.(xlsx?|csv)$/i.test(item.file.name)) return "#26a46d";
  if (/\.docx?$/i.test(item.file.name)) return "#4184ec";
  return "#727983";
}
function title(item: LibraryItem) { return "pr" in item ? item.pr.title : item.file.name; }
function key(item: LibraryItem) { return "pr" in item ? item.pr.url : item.file.path; }
function detail(item: LibraryItem) { return "pr" in item ? item.pr.repo + " #" + item.pr.number : fileType(item.file); }

export function AgentLibrary(p: { client: typeof Personal; state: LibraryState; query: string; filter: Filter; onQuery: (value: string) => void }) {
  const error = signal(""), previewing = signal("");
  const library = computed(() => agentFiles(p.state));
  const filtered = computed(() => {
    const needle = p.query.trim().toLocaleLowerCase();
    return groupedFiles(library().files.filter(item => (p.filter === "all" || category(item) === p.filter) &&
      [title(item), detail(item), "pr" in item ? "PR " + item.pr.url : ""].join(" ").toLocaleLowerCase().includes(needle)));
  });
  async function preview(item: LibraryItem) {
    if (previewing()) return;
    error.set(""); previewing.set(key(item));
    try {
      if ("pr" in item) {
        if (!(await openUrl(item.pr.url)).opened) error.set(t("无法打开 GitHub，请检查默认浏览器", "Unable to open GitHub. Check your default browser."));
      } else await p.client.previewMedia(item.file.path);
    } catch (e) { error.set(title(item) + " · " + String(e)); }
    finally { previewing.set(""); }
  }
  return <View testID="agent-library" style={{ flex: 1, minHeight: 0, gap: 15 }}>
    <View style={{ flexDirection: "row", alignItems: "center", height: 36, gap: 7, paddingHorizontal: 13, borderRadius: 18,
      borderWidth: 0.7, borderColor: dark() ? profile.line : "#dedede", backgroundColor: dark() ? "#303034" : "#ffffff" }}>
      <Icon name="search" />
      <Input testID="library-search" accessibilityLabel={t("搜索资料库", "Search library")} placeholder={t("搜索", "Search")}
        value={p.query} onChange={e => p.onQuery(e.value)} style={{ flex: 1, minWidth: 0, height: 34, fontSize: 14, color: profile.text, placeholderColor: profile.muted }} />
    </View>
    <If when={error()}><Text testID="library-error" style={{ color: dark() ? "#efaaa0" : "#a34c40", fontSize: 12 }}>{localizeError(error())}</Text></If>
    <Scroll testID="library-files" style={{ flex: 1 }} contentStyle={{ gap: 18, paddingBottom: 12 }}>
      <Each of={filtered()} key={group => group.label}>{group => <View style={{ gap: 9 }}>
        <Text style={{ fontSize: 13, paddingLeft: 11, color: profile.muted }}>{group().label}</Text>
        <View style={{ gap: 1 }}>
          <Each of={group().items} key={key}>{item => {
            const pr = () => { const value = item(); return "pr" in value ? value.pr : null; };
            const label = () => title(item()) + " · " + detail(item());
            return <Button accessibilityLabel={label()} onPress={() => void preview(item())}
              tooltip={<Tooltip style={{ maxWidth: 310, padding: 8, backgroundColor: profile.text, borderRadius: 7 }}><Text style={{ color: profile.background, fontSize: 12 }}>{label()}</Text></Tooltip>}
              hoverStyle={{ backgroundColor: well() }} focusVisibleStyle={{ backgroundColor: well() }} activeStyle={{ opacity: 0.6 }}
              style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 39, paddingHorizontal: 10, borderRadius: 9,
                backgroundColor: previewing() === key(item()) ? well() : "transparent" }}>
              <If when={pr()} else={
                <View style={{ width: 18, height: 23, borderRadius: 4, backgroundColor: "#ffffff", borderColor: "#e0e0e0", borderWidth: 0.6, overflow: "hidden" }}>
                  <View style={{ margin: 3, gap: 2 }}>
                    <Each of={[11, 8, 10]}>{width => <View style={{ height: 2, width: width(), backgroundColor: "#d4d4d4" }} />}</Each>
                  </View>
                  <View style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: 6, backgroundColor: tint(item()) }} />
                </View>
              }><Icon name="pr" /></If>
              <Text style={{ flex: 1, minWidth: 0, color: profile.text, fontSize: 14, numberOfLines: 1 }}>{title(item())}</Text>
              <If when={pr()}>{value => <Text style={{ maxWidth: "45%", color: profile.muted, fontSize: 12, numberOfLines: 1 }}>{value().repo.split("/")[1]} #{value().number}</Text>}</If>
            </Button>;
          }}</Each>
        </View>
      </View>}</Each>
      <If when={!filtered().length}><Text style={{ color: profile.muted, fontSize: 13, paddingVertical: 12 }}>{p.query.trim() || p.filter !== "all" ? t("没有匹配的结果", "No matches") : t("暂无交付内容", "No deliveries yet")}</Text></If>
      <If when={library().damaged}><Text style={{ color: profile.muted, fontSize: 12 }}>{t("部分记录无法读取", "Some records could not be read")}</Text></If>
    </Scroll>
  </View>;
}
