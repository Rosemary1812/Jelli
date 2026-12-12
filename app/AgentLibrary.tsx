import { Canvas, Path2D, colorScheme, computed, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Personal } from "personal/native";
import { agentFiles, fileDate, fileType, groupedFiles, type LibraryItem, type LibraryState } from "./library-data";

const dark = () => colorScheme() === "dark";
const text = () => dark() ? "#eeeeee" : "#232b32";
const muted = () => dark() ? "#b1b4ba" : "#616c73";
const well = () => dark() ? "#303034" : "#f3f3ef";
const line = () => dark() ? "#414247" : "#e4e5e3";
const paths = {
  search: "M14 8a6 6 0 1 1-12 0a6 6 0 1 1 12 0 M12.5 12.5l5.5 5.5",
  filter: "M2 4h16 M5 9h10 M8 14h4",
  document: "M4 2h8l4 4v12H4z M11 2v5h5 M7 11h6 M7 14h4",
  image: "M2 3h16v14H2z M3 15l5-6 3 4 2-2 4 5",
};
function Icon(p: { name: keyof typeof paths; color?: string }) {
  return <Canvas style={{ width: 20, height: 20 }} draw={cx => {
    cx.strokeStyle = p.color ?? muted(); cx.lineWidth = 1.5; cx.lineCap = "round"; cx.lineJoin = "round";
    cx.stroke(new Path2D(paths[p.name]));
  }} />;
}

const sources = ["全部", "收到", "交付"] as const;
const types = ["全部类型", "图像", "文档", "视频", "音频"] as const;
function category(item: LibraryItem) {
  if (item.file.name.toLowerCase().endsWith(".svg")) return "图像";
  return { image: "图像", video: "视频", audio: "音频", file: "文档" }[item.file.kind];
}
function Choice(p: { label: string; selected: boolean; choose: () => void }) {
  return <Button accessibilityLabel={p.label} onPress={p.choose} style={{ minHeight: 28, paddingHorizontal: 8, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: p.selected ? well() : "transparent" }}>
    <Text style={{ fontSize: 12, color: p.selected ? text() : muted(), fontWeight: p.selected ? "600" : "400" }}>{p.label}</Text>
  </Button>;
}

export function AgentLibrary(p: { state: LibraryState }) {
  const query = signal(""), filters = signal(false);
  const source = signal<(typeof sources)[number]>("全部"), type = signal<(typeof types)[number]>("全部类型");
  const error = signal(""), previewing = signal("");
  const library = computed(() => agentFiles(p.state));
  const filtered = computed(() => {
    const needle = query().trim().toLocaleLowerCase();
    return groupedFiles(library().files.filter(item =>
      (source() === "全部" || source() === item.direction) && (type() === "全部类型" || type() === category(item)) &&
      `${item.file.name} ${fileType(item.file)}`.toLocaleLowerCase().includes(needle)));
  });
  async function preview(item: LibraryItem) {
    if (previewing()) return;
    error.set(""); previewing.set(item.file.path);
    try { await Personal.previewMedia(item.file.path); }
    catch (e) { error.set(`${item.file.name} · ${String(e)}`); }
    finally { previewing.set(""); }
  }
  return <View testID="agent-library" style={{ flex: 1, minHeight: 0, gap: 12 }}>
    <View style={{ flexDirection: "row", alignItems: "center", height: 36, gap: 8, paddingHorizontal: 10, borderRadius: 9, backgroundColor: well() }}>
      <Icon name="search" /><Input testID="library-search" accessibilityLabel="搜索文件" placeholder={`搜索${p.state.settings.name}的文件`} value={query()} onChange={e => query.set(e.value)} style={{ flex: 1, minWidth: 0, height: 34, fontSize: 13, color: text() }} />
      <Button testID="library-filter" accessibilityLabel="筛选文件" onPress={() => filters.set(!filters())} style={{ width: 28, height: 32, justifyContent: "center", alignItems: "center" }}><Icon name="filter" color={filters() || source() !== "全部" || type() !== "全部类型" ? "#4774c9" : muted()} /></Button>
    </View>
    <If when={filters()}><View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}><Each of={[...sources]}>{value => <Choice label={value()} selected={source() === value()} choose={() => source.set(value())} />}</Each></View>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}><Each of={[...types]}>{value => <Choice label={value()} selected={type() === value()} choose={() => type.set(value())} />}</Each></View>
    </View></If>
    <If when={error()}><Text testID="library-error" style={{ color: dark() ? "#efaaa0" : "#a34c40", fontSize: 12 }}>{error()}</Text></If>
    <Scroll testID="library-files" style={{ flex: 1 }} contentStyle={{ gap: 18, paddingBottom: 12 }}>
      <Each of={filtered()} key={group => group.label}>{group => <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 14, fontWeight: "600", color: muted() }}>{group().label}</Text>
        <Each of={group().items} key={item => item.file.path}>{item => <Button accessibilityLabel={`预览 ${item().file.name}`} onPress={() => { void preview(item()); }} hoverStyle={{ backgroundColor: well() }} style={{ flexDirection: "row", minHeight: 59, alignItems: "center", gap: 12, borderRadius: 6 }}>
          <View style={{ width: 34, height: 36, borderRadius: 8, backgroundColor: well(), alignItems: "center", justifyContent: "center" }}>
            <Icon name={category(item()) === "图像" ? "image" : "document"} color={category(item()) === "图像" ? "#688678" : "#987362"} />
          </View>
          <View style={{ flex: 1, minWidth: 0, minHeight: 59, paddingVertical: 9, borderBottomWidth: 1, borderColor: line(), flexDirection: "row", alignItems: "center", gap: 5 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={{ color: text(), fontSize: 15, fontWeight: "500", numberOfLines: 1 }}>{item().file.name}</Text>
              <Text style={{ color: muted(), fontSize: 12 }}>{[fileType(item().file), fileDate(item().time, group().label === "今天")].filter(Boolean).join(" · ")}</Text>
            </View><Text style={{ color: muted(), fontSize: 17 }}>›</Text>
          </View>
        </Button>}</Each>
      </View>}</Each>
      <If when={!filtered().length}><Text style={{ color: muted(), fontSize: 13, paddingVertical: 12 }}>{library().files.length ? "没有找到匹配的文件" : "还没有收发的文件"}</Text></If>
      <If when={library().damaged}><Text style={{ color: muted(), fontSize: 12 }}>部分文件记录无法读取</Text></If>
    </Scroll>
  </View>;
}
