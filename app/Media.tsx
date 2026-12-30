import { ActionTip } from "./Shortcuts";
import { t, localizeError } from "./i18n";
import { c } from "./palette";
import { platform, AudioPlayer, Canvas, createAnimatedValue, Easing, reduceMotion, Scroll, type ScrollRef, type ViewRef, cleanup, computed, effect, linkedSignal, colorScheme, Image, signal, Text, Video, View, type ContextMenuEvent } from "nsh";
import { Menu } from "nsh/desktop";
import { Button, Dialog, Tooltip } from "nsh/base";
import type { Jelli } from "jelli/native";
import { parseFiles, fileSize, type MediaFile } from "./media-data";

type Presentation = Awaited<ReturnType<typeof Jelli.snapshot>>["messages"][number]["content"][number];
const revealLabel = () => platform.os === "windows" ? t("在文件资源管理器中显示", "Show in File Explorer") : t("在访达中显示", "Show in Finder");
const dark = () => colorScheme() === "dark";
const ink = () => dark() ? "#eeeeee" : "#262529";
const muted = () => dark() ? "#aaa7b0" : "#716d77";
const paper = () => dark() ? "#242428" : "#ffffff";
const well = () => dark() ? "#1b1b1e" : "#f0efed";
const line = () => dark() ? "#3b393f" : "#e6e3e7";
function clock(seconds: number) {
  const n = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
}

function MediaAction(p: { label: string; icon: "play" | "pause" | "open" | "folder"; press: () => void }) {
  const primary = p.icon === "play" || p.icon === "pause";
  const size = primary ? 34 : 30;
  return <Button accessibilityLabel={p.label} onPress={p.press} tooltip={<ActionTip label={p.label} />}
    hoverStyle={{ backgroundColor: primary ? line() : well() }}
    focusVisibleStyle={{ borderWidth: 2, borderColor: muted() }}
    style={{ width: size, height: size, borderRadius: primary ? 17 : 8, alignItems: "center", justifyContent: "center", backgroundColor: primary ? well() : "transparent" }}>
    <Canvas style={{ width: 18, height: 18 }} draw={ctx => {
      ctx.fillStyle = ink();
      ctx.strokeStyle = muted();
      ctx.lineWidth = 1.5;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      if (p.icon === "play") {
        ctx.moveTo(6, 3); ctx.lineTo(15, 9); ctx.lineTo(6, 15); ctx.closePath(); ctx.fill();
      } else if (p.icon === "pause") {
        ctx.fillRect(4, 3, 3.5, 12); ctx.fillRect(10.5, 3, 3.5, 12);
      } else if (p.icon === "open") {
        ctx.moveTo(8, 4); ctx.lineTo(3, 4); ctx.lineTo(3, 15); ctx.lineTo(14, 15); ctx.lineTo(14, 10);
        ctx.moveTo(8, 10); ctx.lineTo(15, 3); ctx.moveTo(10, 3); ctx.lineTo(15, 3); ctx.lineTo(15, 8); ctx.stroke();
      } else {
        ctx.moveTo(2, 4); ctx.lineTo(7, 4); ctx.lineTo(9, 6); ctx.lineTo(16, 6); ctx.lineTo(16, 14);
        ctx.lineTo(2, 14); ctx.closePath(); ctx.moveTo(2, 8); ctx.lineTo(16, 8); ctx.stroke();
      }
    }} />
  </Button>;
}

function FileCard(p: { taskAttachment?: boolean; client: typeof Jelli; file: MediaFile; width: number; grouped: boolean; outgoing?: boolean; compact?: boolean; zoom: () => void }) {
  const error = signal(""), imageState = signal<"loading" | "ready" | "failed">("loading"), ratio = signal(1.6);
  const imageWidth = () => p.compact ? 76 : Math.min(p.width, 360, ratio() * (p.grouped ? 180 : 240));
  const imageHeight = () => p.compact ? 76 : imageWidth() / ratio();
  const extension = () => p.file.name.split(".").at(-1)?.toUpperCase().slice(0, 7) || "FILE";
  async function open(reveal: boolean) {
    error.set("");
    try { await p.client.openMedia(p.file.path, reveal); } catch (e) { error.set(String(e)); }
  }
  function imageError() { imageState.set("failed"); error.set("图片无法读取，可打开文件检查"); }
  function showMenu(e: ContextMenuEvent) {
    void Menu.popup([
      { label: t("打开文件", "Open file"), onSelect: () => { void open(false); } },
      { label: revealLabel(), onSelect: () => { void open(true); } },
    ], e.pagePosition).catch(reason => error.set(String(reason)));
  }
  if (p.taskAttachment && p.file.kind === "file") {
    return <View onContextMenu={showMenu} style={{ width: "100%", gap: 4 }}>
      <Button testID={`media-${p.file.id}`} accessibilityLabel={t(`打开 ${p.file.name}`, `Open ${p.file.name}`)}
        onPress={() => { void open(false); }} hoverStyle={{ backgroundColor: well() }} focusVisibleStyle={{ borderColor: c.accent }}
        style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 10, paddingVertical: 7, gap: 10, borderWidth: 1, borderColor: line(), borderRadius: 9 }}>
        <View style={{ width: 23, height: 29, borderWidth: 1, borderColor: line(), borderRadius: 4, backgroundColor: paper(), justifyContent: "center" }}>
          <Text style={{ color: extension() === "PDF" ? "#de6052" : muted(), textAlign: "center", fontSize: 9, fontWeight: "600", numberOfLines: 1 }}>{extension().slice(0, 3)}</Text>
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: ink(), fontSize: 14, fontWeight: "500", numberOfLines: 1 }}>{p.file.name}</Text>
          <Text style={{ color: muted(), fontSize: 12 }}>{fileSize(p.file.size)}</Text>
        </View>
        <Text style={{ color: muted(), fontSize: 14 }}>↗</Text>
      </Button>
      <If when={error()}><Text style={{ color: "#b45147", fontSize: 12 }}>{localizeError(error())}</Text></If>
    </View>;
  }
  if (p.compact || p.file.kind === "image" || p.file.kind === "file") {
    return <View onContextMenu={showMenu} style={{ maxWidth: "100%", gap: 4, alignItems: p.outgoing ? "flex-end" : "flex-start" }}>
      <Button testID={`media-${p.file.id}`}
        accessibilityLabel={p.file.kind === "image" ? t(`预览 ${p.file.name}`, `Preview ${p.file.name}`) : t(`打开 ${p.file.name}`, `Open ${p.file.name}`)}
        tooltip={p.file.kind === "image" ? undefined : <Tooltip style={{ maxWidth: 320, padding: 8, backgroundColor: ink(), borderRadius: 7 }}>
          <Text style={{ color: paper(), fontSize: 12 }}>{p.file.name} · {fileSize(p.file.size)}</Text>
        </Tooltip>}
        disabled={imageState() === "failed"} onPress={() => p.file.kind === "image" ? p.zoom() : void open(false)}
        hoverStyle={{ backgroundColor: well() }} focusVisibleStyle={{ borderWidth: 2, borderColor: c.accent }}
        style={p.file.kind === "image"
          ? { width: imageWidth(), height: imageHeight(), overflow: "hidden", borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: imageState() === "ready" ? "transparent" : well() }
          : { flexDirection: "row", gap: 8, maxWidth: "100%", alignItems: "center", paddingHorizontal: 14, height: 38, borderRadius: 19, borderWidth: 1, borderColor: line(), backgroundColor: paper() }}>
        <If when={p.file.kind === "image"} else={<>
          <Canvas style={{ width: 16, height: 18 }} draw={ctx => {
            ctx.strokeStyle = extension() === "PDF" ? "#de6052" : muted();
            ctx.lineWidth = 1.5; ctx.lineJoin = "round"; ctx.beginPath();
            ctx.moveTo(2, 1); ctx.lineTo(9, 1); ctx.lineTo(14, 6); ctx.lineTo(14, 17);
            ctx.lineTo(2, 17); ctx.closePath(); ctx.moveTo(9, 1); ctx.lineTo(9, 6); ctx.lineTo(14, 6); ctx.stroke();
          }} />
          <Text style={{ flexShrink: 1, minWidth: 0, color: ink(), fontSize: 14, numberOfLines: 1 }}>{p.file.name}</Text>
        </>}>
          <If when={imageState() !== "failed"} else={<Text style={{ color: muted(), fontSize: 13 }}>{t("无法预览", "Preview unavailable")}</Text>}>
            <Image src={p.file.path} onLoad={e => { if (!p.compact && e.size.width > 0 && e.size.height > 0) ratio.set(e.size.width / e.size.height); imageState.set("ready"); }} onError={imageError} style={{ width: "100%", height: "100%", objectFit: p.compact ? "cover" : "contain" }} />
            <If when={!p.compact && imageState() === "loading"}><Text style={{ position: "absolute", color: muted(), fontSize: 12 }}>{t("正在载入…", "Loading…")}</Text></If>
          </If>
          <If when={extension() === "GIF"}><Text style={{ position: "absolute", top: 8, left: 8, paddingHorizontal: 5, paddingVertical: 2, backgroundColor: "#00000099", color: "#ffffff", fontSize: 10, borderRadius: 4 }}>GIF</Text></If>
        </If>
      </Button>
      <If when={error()}><Text style={{ color: "#b45147", fontSize: 12, lineHeight: 17 }}>{localizeError(error())}</Text></If>
    </View>;
  }
  const isVideo = p.file.kind === "video";
  const playing = signal(false), time = signal(0), duration = signal(0);
  const waveWidth = signal(0);
  let audio: AudioPlayer | undefined;
  cleanup(() => audio?.dispose());
  function ended() {
    playing.set(false);
    time.set(0);
    audio?.seek(0);
  }
  function failed() {
    playing.set(false);
    error.set(isVideo ? "视频无法播放，请尝试打开文件" : "音频无法播放，请尝试打开文件");
  }
  function toggle() {
    error.set("");
    try {
      if (!audio) {
        audio = new AudioPlayer(p.file.path);
        audio.on("load", e => duration.set(e.duration));
        audio.on("progress", e => time.set(e.currentTime));
        audio.on("end", ended);
        audio.on("error", failed);
      }
      if (playing()) audio.pause();
      else void audio.play().catch(failed);
      playing.set(!playing());
    } catch { failed(); }
  }
  return <View testID={`media-${p.file.id}`} onContextMenu={showMenu} style={{ width: p.width, maxWidth: "100%", borderWidth: 1, borderColor: line(), borderRadius: 15, backgroundColor: paper(), overflow: "hidden" }}>
    <If when={isVideo}>
      <Video src={p.file.path} onLoad={e => duration.set(e.duration)} controls paused
        onError={failed} style={{ width: "100%", height: Math.min(260, (p.width - 2) * .5625), objectFit: "contain", backgroundColor: "#151518" }} />
    </If>
    <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <If when={!isVideo}>
          <MediaAction icon={playing() ? "pause" : "play"} press={toggle}
            label={playing() ? t("暂停音频", "Pause audio") : t("播放音频", "Play audio")} />
        </If>
        <View tooltip={<Tooltip style={{ maxWidth: 320, padding: 8, backgroundColor: ink(), borderRadius: 7 }}><Text style={{ color: paper(), fontSize: 12 }}>{p.file.name}</Text></Tooltip>} style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: ink(), fontSize: 13, fontWeight: "500", numberOfLines: 1 }}>{p.file.name}</Text>
          <Text style={{ color: muted(), fontSize: 11, numberOfLines: 1 }}>{extension()} · {fileSize(p.file.size)}{isVideo && duration() > 0 ? " · " + clock(duration()) : ""}</Text>
        </View>
        <View style={{ flexDirection: "row", gap: 2 }}>
          <MediaAction icon="open" label={t("打开文件", "Open file")} press={() => { void open(false); }} />
          <MediaAction icon="folder" label={revealLabel()} press={() => { void open(true); }} />
        </View>
      </View>
      <If when={!isVideo}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <View style={{ flex: 1 }} onLayout={e => waveWidth.set(e.bounds.size.width)}>
            <Canvas style={{ height: 26, width: "100%" }} draw={ctx => {
              // Decorative waveform. Only the played fraction comes from the audio stream.
              const count = Math.floor(waveWidth() / 6);
              const played = duration() > 0 ? time() / duration() : 0;
              ctx.lineWidth = 3;
              ctx.lineCap = "round";
              for (let i = 0; i < count; i++) {
                const x = (i + 0.5) * waveWidth() / count;
                const h = 1 + 10 * Math.abs(Math.sin(i * 9) * Math.cos(i * 0.29));
                ctx.strokeStyle = i < played * count ? ink() : dark() ? "#5c5b63" : "#d8d7db";
                ctx.beginPath(); ctx.moveTo(x, 13 - h); ctx.lineTo(x, 13 + h); ctx.stroke();
              }
            }} />
          </View>
          <Text testID="audio-time" style={{ color: muted(), fontSize: 12 }}>{duration() > 0 ? clock(time()) + " / " + clock(duration()) : clock(time())}</Text>
        </View>
      </If>
      <If when={error()}><Text style={{ color: "#b45147", fontSize: 12, lineHeight: 17 }}>{localizeError(error())}</Text></If>
    </View>
  </View>;
}
function GalleryButton(p: { label: string; icon: string; press: () => void; disabled?: boolean; plain?: boolean }) {
  return <Button accessibilityLabel={p.label} onPress={p.press} disabled={p.disabled}
    hoverStyle={{ backgroundColor: "#505053" }} focusVisibleStyle={{ borderColor: "#ffffff", borderWidth: 1 }}
    style={{ width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center",
      backgroundColor: p.plain ? "transparent" : "#29292be6", opacity: p.disabled ? 0.4 : 1 }}>
    <Text style={{ color: "#ffffff", fontSize: 21 }}>{p.icon}</Text>
  </Button>;
}

function GalleryImage(p: { file: MediaFile; scale: number; failed: boolean; fail: () => void; close: () => void }) {
  const viewport = signal({ width: 0, height: 0 });
  const ratio = linkedSignal(() => { p.file.path; return 0; });
  const reveal = createAnimatedValue(1);
  effect(() => {
    p.file.id;
    reveal.set(reduceMotion() ? 1 : 0);
    if (!reduceMotion()) reveal.timing(1, { duration: 160, easing: Easing.out(Easing.cubic) });
  });
  return <View testID="gallery-stage" focusable={false}
    onLayout={({ bounds }) => viewport.set(bounds.size)}
    onPress={({ position }) => {
      // The Image fills the stage, but contain paints only this centered rectangle.
      const { width, height } = viewport(), aspect = ratio();
      if (!aspect || p.failed) { p.close(); return; }
      const w = Math.min(width, height * aspect) * p.scale;
      if (Math.abs(position.x - width / 2) > w / 2 || Math.abs(position.y - height / 2) > w / aspect / 2) p.close();
    }} style={{ flex: 1, height: "100%", overflow: "hidden", alignItems: "center", justifyContent: "center" }}>
    <If when={!p.failed} else={<Text style={{ color: "#ffffff" }}>{t("图片无法读取", "Cannot read image")}</Text>}>
      <Image accessibilityLabel={p.file.name} src={p.file.path} onError={p.fail}
        onLoad={({ size }) => { if (size.width > 0 && size.height > 0) ratio.set(size.width / size.height); }}
        style={{ pointerEvents: "none", width: "100%", height: "100%", objectFit: "contain",
          opacity: reveal.interpolate({ inputRange: [0, 1], outputRange: [.65, 1] }),
          transform: [{ scale: p.scale }, { scale: reveal.interpolate({ inputRange: [0, 1], outputRange: [.965, 1] }) }] }} />
    </If>
  </View>;
}

export function Files(p: { taskAttachment?: boolean; client: typeof Jelli; files: MediaFile[]; outgoing?: boolean; caption?: boolean; compact?: boolean; onRemove?: (path: string) => void }) {
  const selected = signal<MediaFile | null>(null), scale = signal(1), width = signal(280), zoomError = signal(false);
  const images = () => p.files.filter(f => f.kind === "image");
  const columns = () => images().length > 1 && width() >= 330 ? 2 : 1;
  const wrap = () => columns() > 1;
  const cardWidth = (file: MediaFile) => file.kind === "image" ? Math.floor((width() - (columns() - 1) * 10) / columns()) : width();
  const close = () => selected.set(null);
  function step(delta: number) {
    const all = images(), index = all.findIndex(f => f.id === selected()?.id);
    selected.set(all[(index + delta + all.length) % all.length] ?? null); scale.set(1); zoomError.set(false);
  }
  return <View testID="media-group" onLayout={e => { if (e.bounds.size.width > 0) width.set(e.bounds.size.width); }} style={p.compact ? {} : { width: "100%", maxWidth: 560, marginTop: p.caption ? 10 : 0, gap: 10 }}>
    <View style={p.compact ? { flexDirection: "row", alignItems: "center", gap: 8 } : { width: "100%", gap: 10, flexDirection: wrap() ? "row" : "column", flexWrap: wrap() ? "wrap" : "nowrap",
      alignItems: p.outgoing && !wrap() ? "flex-end" : "flex-start", justifyContent: p.outgoing && wrap() ? "flex-end" : "flex-start" }}>
      <Each of={p.files} key={file => file.id}>{file => {
        const card = <FileCard taskAttachment={p.taskAttachment} outgoing={p.outgoing} compact={p.compact} client={p.client} file={file()} width={cardWidth(file())} grouped={columns() > 1}
          zoom={() => { selected.set(file()); scale.set(1); zoomError.set(false); }} />;
        if (!p.onRemove) return card;
        const fade = createAnimatedValue(reduceMotion() ? 1 : 0);
        if (!reduceMotion()) fade.timing(1, { duration: 140 });
        const hovered = signal(false);
        return <View onMouseEnter={() => hovered.set(true)} onMouseLeave={() => hovered.set(false)}
          style={{ maxWidth: 212, paddingTop: 3, paddingRight: 3, opacity: fade }}>
          {card}
          <If when={hovered()}><Button accessibilityLabel={t(`移除 ${file().name}`, `Remove ${file().name}`)} onPress={() => p.onRemove?.(file().path)}
            hoverStyle={{ backgroundColor: "#505153" }}
            style={{ position: "absolute", right: 0, top: 0, width: 16, height: 16, borderRadius: 8, backgroundColor: "#6b6c6e", alignItems: "center", justifyContent: "center" }}>
            <Canvas style={{ width: 8, height: 8 }} draw={ctx => {
              ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 0.85; ctx.lineCap = "round"; ctx.beginPath();
              ctx.moveTo(1.5, 1.5); ctx.lineTo(6.5, 6.5); ctx.moveTo(6.5, 1.5); ctx.lineTo(1.5, 6.5); ctx.stroke();
            }} />
          </Button></If>
        </View>;
      }}</Each>
    </View>
    <If when={selected()}>{file => <Dialog testID="media-gallery" animation={reduceMotion() ? "none" : "fade"}
      accessibilityLabel={t("图片图库", "Gallery")} onOpenChange={e => { if (!e.open) close(); }}
      backdropStyle={{ backgroundColor: "#111113e6" }}
      style={{ position: "absolute", top: 32, bottom: 10, left: 10, right: 10, backgroundColor: "transparent" }}>
      <View testID="gallery-content" focusable={false} onPress={close} style={{ flex: 1 }}>
        <View style={{ alignItems: "flex-end" }}>
          <GalleryButton label={t("关闭图库", "Close gallery")} icon="×" press={close} />
        </View>
        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <If when={images().length > 1}>
            <GalleryButton label={t("上一张", "Previous")} icon="‹" press={() => step(-1)} />
          </If>
          <GalleryImage file={file()} scale={scale()} failed={zoomError()} fail={() => zoomError.set(true)} close={close} />
          <If when={images().length > 1}>
            <GalleryButton label={t("下一张", "Next")} icon="›" press={() => step(1)} />
          </If>
        </View>
        <View focusable={false} onPress={() => { /* The zoom toolbar is not backdrop. */ }} style={{ alignSelf: "center", marginTop: 10, flexDirection: "row", alignItems: "center",
          borderRadius: 19, padding: 2, backgroundColor: "#29292be6" }}>
          <GalleryButton plain label={t("缩小", "Zoom out")} icon="−" disabled={scale() <= 1 || zoomError()} press={() => scale.set(Math.max(1, scale() - 0.5))} />
          <Text style={{ color: "#ffffff", fontSize: 13, width: 54, textAlign: "center" }}>{Math.round(scale() * 100)}%</Text>
          <GalleryButton plain label={t("放大", "Zoom in")} icon="+" disabled={scale() >= 4 || zoomError()} press={() => scale.set(Math.min(4, scale() + 0.5))} />
        </View>
      </View>
    </Dialog>}</If>
  </View>;
}
export function Media(p: { taskAttachment?: boolean; client: typeof Jelli; content: Presentation; outgoing?: boolean; caption?: boolean }) {
  // The PR link is already in the message body.
  if (p.content.kind === "pull_request" && p.content.version === 1 && p.caption) return null;
  if (p.content.kind !== "files") return <Text style={{ color: ink() }}>{t("此版本暂不支持该展示内容", "This version cannot display this content")}</Text>;
  if (p.content.version !== 1) return <Text style={{ color: ink() }}>{t("请更新客户端以查看此展示", "Update Jelli to view this content")}</Text>;
  try { return <Files taskAttachment={p.taskAttachment} outgoing={p.outgoing} caption={p.caption} client={p.client} files={parseFiles(p.content.data)} />; }
  catch { return <Text style={{ color: "#b45147" }}>{t("展示记录损坏，文字历史仍可查看", "Content damaged. Text history is still available.")}</Text>; }
}
export function createAttachmentPreview(text: () => string, load: (value: string) => Promise<string>) {
  // Draft edits replace the composer state even when the attachments are
  // unchanged. Key preview work and its error state to the file list alone.
  const source = computed(text);
  // While a paste is being resolved keep existing cards mounted, but never
  // show a removed file or a file belonging to a different draft.
  const hasFiles = computed(() => source().includes("- `"));
  const loaded = linkedSignal<MediaFile[]>(() => { hasFiles(); return []; });
  const files = computed(() => {
    const lines = source().split("\n");
    return loaded().filter(file => lines.includes("- `" + file.path + "`"));
  });
  const error = linkedSignal(() => { source(); return ""; });
  effect(() => {
    const text = source();
    if (!text.includes("- `")) return;
    let current = true;
    void load(text).then(data => {
      if (current) loaded.set(parseFiles(data));
    }).catch(e => { if (current) error.set(String(e)); });
    return () => { current = false; };
  });
  return { files, error };
}

export function AttachmentPreview(p: { client: typeof Jelli; text: string; beforeExpand: () => () => void; onRemove: (path: string) => void }) {
  const { files, error } = createAttachmentPreview(() => p.text, async text => p.client.attachmentPreview(text));
  let strip: ScrollRef | undefined, container: ViewRef | undefined;
  const stripHeight = computed(() => !files().length ? 0 : files().some(file => file.kind === "image") ? 92 : 54);
  let previous = 0, previousHeight = 0, revealLast = false;
  let afterExpand: (() => void) | undefined;
  effect(() => {
    const height = stripHeight(), count = files().length;
    if (height === previousHeight && count === previous) return;
    if (height !== previousHeight && !reduceMotion())
      container?.animateLayout({ type: "bezier", bezier: [0.2, 0, 0, 1], duration: 170 });
    if (height > previousHeight) afterExpand = p.beforeExpand();
    else if (height < previousHeight) afterExpand = undefined;
    previousHeight = height;
    revealLast = count > previous;
    previous = count;
  });
  return <View ref={ref => { container = ref; }}>
    <If when={files().length}>
      <Scroll horizontal ref={ref => { strip = ref; }} testID="draft-attachments" scrollbar={false}
        style={{ height: stripHeight(), marginHorizontal: 5 }}>
        <View style={{ paddingTop: 3, paddingHorizontal: 2 }} onLayout={() => {
          afterExpand?.();
          afterExpand = undefined;
          if (!revealLast) return;
          revealLast = false;
          strip?.scrollToEnd({ animated: !reduceMotion() });
        }}>
          <Files compact onRemove={p.onRemove} client={p.client} files={files()} />
        </View>
      </Scroll>
    </If>
    <If when={error()}><Text style={{ color: "#b45147" }}>{localizeError(error())}</Text></If>
  </View>;
}
