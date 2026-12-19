import { t, localizeError } from "./i18n";
import { Canvas, Path2D, computed, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import type { Personal } from "personal/native";
import { agentFiles, fileDate, fileType, groupedFiles, type LibraryItem, type LibraryState } from "./library-data";
import { dark, profile } from "./palette";

const text = () => dark() ? "#eeeeee" : profile.text;
const muted = () => dark() ? "#b1b4ba" : profile.muted;
const well = () => dark() ? "#303034" : "#1c1c1c0f";
const line = () => dark() ? "#414247" : profile.line;
const paths = {
  search: "M14 8a6 6 0 1 1-12 0a6 6 0 1 1 12 0 M12.5 12.5l5.5 5.5",
  document: "M4 2h8l4 4v12H4z M11 2v5h5 M7 11h6 M7 14h4",
  image: "M2 3h16v14H2z M3 15l5-6 3 4 2-2 4 5",
};
function Icon(p: { name: keyof typeof paths; color?: string }) {
  return <Canvas style={{ width: 20, height: 20 }} draw={cx => {
    cx.strokeStyle = p.color ?? muted(); cx.lineWidth = 1.5; cx.lineCap = "round"; cx.lineJoin = "round";
    cx.stroke(new Path2D(paths[p.name]));
  }} />;
}

function isImage(item: LibraryItem) {
  return item.file.kind === "image" || item.file.name.toLowerCase().endsWith(".svg");
}
export function AgentLibrary(p: { client: typeof Personal; state: LibraryState; query: string; onQuery: (value: string) => void }) {
  const error = signal(""), previewing = signal("");
  const library = computed(() => agentFiles(p.state));
  const filtered = computed(() => {
    const needle = p.query.trim().toLocaleLowerCase();
    return groupedFiles(library().files.filter(item =>
      `${item.file.name} ${fileType(item.file)}`.toLocaleLowerCase().includes(needle)));
  });
  async function preview(item: LibraryItem) {
    if (previewing()) return;
    error.set(""); previewing.set(item.file.path);
    try { await p.client.previewMedia(item.file.path); }
    catch (e) { error.set(`${item.file.name} · ${String(e)}`); }
    finally { previewing.set(""); }
  }
  return <View testID="agent-library" style={{ flex: 1, minHeight: 0, gap: 12 }}>
    <View style={{ flexDirection: "row", alignItems: "center", height: 36, gap: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: well() }}>
      <Icon name="search" /><Input testID="library-search" accessibilityLabel={t("搜索文件", "Search files")} placeholder={t(`搜索${p.state.settings.name}的文件`, `Search files for ${p.state.settings.name}`)} value={p.query} onChange={e => p.onQuery(e.value)} style={{ flex: 1, minWidth: 0, height: 34, fontSize: 13, color: text(), placeholderColor: dark() ? undefined : "#1c1c1c8f" }} />
    </View>
    <If when={error()}><Text testID="library-error" style={{ color: dark() ? "#efaaa0" : "#a34c40", fontSize: 12 }}>{localizeError(error())}</Text></If>
    <Scroll testID="library-files" style={{ flex: 1 }} contentStyle={{ gap: 18, paddingBottom: 12 }}>
      <Each of={filtered()} key={group => group.label}>{group => <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 14, fontWeight: "600", color: muted() }}>{group().label}</Text>
        <Each of={group().items} key={item => item.file.path}>{item => <Button accessibilityLabel={t(`预览 ${item().file.name}`, `Preview ${item().file.name}`)} onPress={() => { void preview(item()); }} hoverStyle={{ backgroundColor: well() }} style={{ flexDirection: "row", minHeight: 59, alignItems: "center", gap: 12, borderRadius: 6 }}>
          <View style={{ width: 34, height: 36, borderRadius: 8, backgroundColor: well(), alignItems: "center", justifyContent: "center" }}>
            <Icon name={isImage(item()) ? "image" : "document"} color={isImage(item()) ? "#688678" : "#987362"} />
          </View>
          <View style={{ flex: 1, minWidth: 0, minHeight: 59, paddingVertical: 9, borderBottomWidth: 1, borderColor: line(), flexDirection: "row", alignItems: "center", gap: 5 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={{ color: text(), fontSize: 15, fontWeight: "500", numberOfLines: 1 }}>{item().file.name}</Text>
              <Text style={{ color: muted(), fontSize: 12 }}>{[fileType(item().file), fileDate(item().time, group().label === t("今天", "Today"))].filter(Boolean).join(" · ")}</Text>
            </View><Text style={{ color: muted(), fontSize: 17 }}>›</Text>
          </View>
        </Button>}</Each>
      </View>}</Each>
      <If when={!!p.query.trim() && !filtered().length}><Text style={{ color: muted(), fontSize: 13, paddingVertical: 12 }}>{t("没有找到匹配的文件", "No matching files")}</Text></If>
      <If when={library().damaged}><Text style={{ color: muted(), fontSize: 12 }}>{t("部分文件记录无法读取", "Some file records could not be read")}</Text></If>
    </Scroll>
  </View>;
}
