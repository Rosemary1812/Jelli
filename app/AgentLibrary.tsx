import { PagePanel } from "./GenUI";
import { offlinePage } from "./genui-page";
import { t, localizeError } from "./i18n";
import { Canvas, Path2D, computed, platform, openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Input, Tooltip } from "nsh/base";
import type { Jelli } from "jelli/native";
import { agentFiles, fileType, type LibraryItem, type LibraryState } from "./library-data";
import { clockTime, dayLabel } from "./sidebar-dates";
import { dark, profile } from "./palette";

const well = () => dark() ? "#ffffff16" : "#1c1c1c0f";
const paths = {
  page: "M2 3h16v14H2Z M2 7h16 M6 11h8 M6 14h4",
  search: "M14 8a6 6 0 1 1-12 0a6 6 0 1 1 12 0 M12.5 12.5l5.5 5.5",
  file: "M4 2h8l5 5v11H4Z M12 2v5h5",
  archive: "M2 5h6l2 2h8v11H2Z M2 9h16",
  pr: "M5 7v6 M7 5a2 2 0 1 1-4 0a2 2 0 1 1 4 0 M7 15a2 2 0 1 1-4 0a2 2 0 1 1 4 0 M17 15a2 2 0 1 1-4 0a2 2 0 1 1 4 0 M15 13V8q0-3-3-3h-2 M12 3l-2 2 2 2",
};
function Icon(p: { name: keyof typeof paths; color?: string }) {
  return <Canvas style={{ width: 20, height: 20 }} draw={cx => {
    cx.strokeStyle = p.name === "pr" ? (dark() ? "#7bc49e" : "#28825a") : p.color ?? profile.text;
    cx.lineWidth = 1.4; cx.lineCap = "round"; cx.lineJoin = "round";
    cx.stroke(new Path2D(paths[p.name]));
  }} />;
}

function title(item: LibraryItem) { return "pr" in item ? item.pr.title : item.file.name; }
function key(item: LibraryItem) { return "pr" in item ? item.pr.url : item.file.path; }
function detail(item: LibraryItem) { return "pr" in item ? item.pr.repo + " #" + item.pr.number : fileType(item.file); }

export function AgentLibrary(p: { client: typeof Jelli; state: LibraryState; query: string; onQuery: (value: string) => void }) {
  const error = signal(""), previewing = signal(""), expanded = signal(false);
  const library = computed(() => agentFiles(p.state));
  const opened = signal("");
  const pages = computed(() => library().pages.filter(({ page }) =>
    page.title.toLocaleLowerCase().includes(p.query.trim().toLocaleLowerCase())));
  const filtered = computed(() => {
    const needle = p.query.trim().toLocaleLowerCase();
    return library().files.filter(item =>
      [title(item), detail(item), "pr" in item ? "PR " + item.pr.url : ""].join(" ").toLocaleLowerCase().includes(needle));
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
    <Scroll testID="library-files" style={{ flex: 1 }} contentStyle={{ gap: 4, paddingBottom: 12 }}>
      <If when={pages().length}>
        <Text style={{ fontSize: 14, color: profile.muted, paddingHorizontal: 4, paddingBottom: 8 }}>{t("交互页面", "Interactive pages")}</Text>
      </If>
      <Each of={pages()} key={entry => JSON.stringify([entry.content.agentId, entry.content.id, entry.page.revision])}>{entry => {
        const id = entry().content.id;
        const ownerKey = JSON.stringify([entry().content.agentId, id]);
        const active = () => opened() === ownerKey;
        const saving = signal(false), result = signal("");
        async function save() {
          if (saving()) return;
          saving.set(true);
          result.set("");
          try {
            const { html, state } = entry().page;
            const path = await p.client.exportHtml(offlinePage(html, state));
            result.set(t("已保存至下载文件夹 · ", "Saved to Downloads · ") + path.split(/[\\/]/).pop());
          } catch (e) { result.set(localizeError(String(e))); }
          finally { saving.set(false); }
        }
        return <View style={{ gap: 6, paddingBottom: 6 }}>
          <Button testID={`library-page-${id}`} accessibilityLabel={entry().page.title}
            onPress={() => opened.set(active() ? "" : ownerKey)} hoverStyle={{ backgroundColor: well() }}
            focusVisibleStyle={{ backgroundColor: well() }}
            style={{ flexDirection: "row", gap: 12, alignItems: "center", padding: 6, borderRadius: 10, backgroundColor: active() ? well() : "transparent" }}>
            <Icon name="page" />
            <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
              <Text style={{ color: profile.text, fontSize: 15, numberOfLines: 1 }}>{entry().page.title}</Text>
              <Text style={{ color: profile.muted, fontSize: 13 }}>{entry().page.submitted ? t("已提交", "Submitted") : dayLabel(entry().time) }</Text>
            </View>
            <Text style={{ color: profile.muted }}>{active() ? "⌃" : "⌄"}</Text>
          </Button>
          <If when={active()}>
            <View style={{ gap: 8, paddingHorizontal: 6 }}>
              <Button testID={`library-export-${id}`} disabled={saving()} onPress={() => void save()}
                style={{ paddingVertical: 8, alignItems: "center", borderRadius: 8, backgroundColor: well() }}>
                <Text style={{ color: profile.text, fontSize: 14 }}>{t("导出 HTML", "Export HTML")}</Text>
              </Button>
              <Text style={{ color: profile.muted, fontSize: 12 }}>{t("离线副本包含已保存的数据，可在本地交互，无法提交给 Agent 或同步更改。", "The offline copy includes saved data. Local interactions work, but cannot submit to the agent or sync changes.")}</Text>
              <If when={result()}><Text testID="library-export-result" style={{ color: profile.text, fontSize: 12 }}>{result()}</Text></If>
              <If when={platform.os === "macos"} else={<Text style={{ color: profile.muted }}>{t("此平台暂不支持打开交互页面", "Interactive pages are unavailable on this platform")}</Text>}>
                <PagePanel client={p.client} content={() => entry().content} />
              </If>
            </View>
          </If>
        </View>;
      }}</Each>
      <If when={filtered().length}>
        <Text style={{ fontSize: 14, color: profile.muted, paddingHorizontal: 4, paddingBottom: 8 }}>{t("文件", "Files")}</Text>
      </If>
      <Each of={expanded() || p.query.trim() ? filtered() : filtered().slice(0, 8)} key={key}>{item => {
        const value = () => item();
        const label = () => title(value()) + " · " + detail(value());
        const archive = () => !("pr" in value()) && /\.(zip|tar|gz|7z|rar)$/i.test(title(value()));
        return <Button accessibilityLabel={label()} onPress={() => void preview(value())}
          tooltip={<Tooltip style={{ maxWidth: 310, padding: 8, backgroundColor: profile.text, borderRadius: 7 }}><Text style={{ color: profile.background, fontSize: 12 }}>{label()}</Text></Tooltip>}
          hoverStyle={{ backgroundColor: well() }} focusVisibleStyle={{ backgroundColor: well() }} activeStyle={{ opacity: 0.6 }}
          style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, minHeight: 48, paddingHorizontal: 6, paddingVertical: 8, borderRadius: 10,
            backgroundColor: previewing() === key(value()) ? well() : "transparent" }}>
          <Icon name={"pr" in value() ? "pr" : archive() ? "archive" : "file"} color={/\.docx?$/i.test(title(value())) ? "#187ff8" : /\.(xlsx?|csv)$/i.test(title(value())) ? "#28825a" : /\.pdf$/i.test(title(value())) ? "#d43841" : undefined} />
          <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
            <Text style={{ color: profile.text, fontSize: 15, numberOfLines: 1 }}>{title(value())}</Text>
            <Text style={{ color: profile.muted, fontSize: 13, numberOfLines: 1 }}>{value().time === undefined ? detail(value()) : dayLabel(value().time) + " · " + clockTime(value().time!)}</Text>
          </View>
        </Button>;
      }}</Each>
      <If when={!p.query.trim() && filtered().length > 8}>
        <Button onPress={() => expanded.set(!expanded())} style={{ paddingVertical: 8, paddingHorizontal: 7 }}>
          <Text style={{ color: profile.muted, fontSize: 14 }}>{expanded() ? t("收起", "Show less") : t("⌄  查看更多", "⌄  Show more")}</Text>
        </Button>
      </If>
      <If when={!filtered().length && !pages().length}><Text style={{ color: profile.muted, fontSize: 13, paddingVertical: 12 }}>{p.query.trim() ? t("没有匹配的结果", "No matches") : t("暂无交付内容", "No deliveries yet")}</Text></If>
      <If when={library().damaged}><Text style={{ color: profile.muted, fontSize: 12 }}>{t("部分记录无法读取", "Some records could not be read")}</Text></If>
    </Scroll>
  </View>;
}
