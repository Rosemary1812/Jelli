import { colorScheme, effect, mount, Scroll, signal, Text, View } from "nsh";
import { Personal } from "personal/native";
import { Files } from "./Media";
import { parseFiles, type MediaFile } from "./media-data";

function Preview() {
  const files = signal<MediaFile[]>([]), error = signal("");
  effect(() => {
    void Personal.snapshot("").then(snapshot => {
      const record = snapshot.messages.flatMap(message => message.content).filter(content => content.kind === "files").at(-1);
      if (!record) throw new Error("Present the media fixtures first");
      const source = parseFiles(record.data);
      files.set([
        ...source.filter(file => file.kind === "image"),
        { id: "missing", name: "missing-image.png", path: "/nonexistent/tidepool-media-preview.png", kind: "image", size: 1024 },
        { id: "long-name", name: "项目最终报告—包含很长的中文文件名和版本说明—review-final-version-2026.txt", path: source.find(file => file.kind === "file")?.path ?? "/nonexistent/report.txt", kind: "file", size: 107 },
      ]);
    }).catch(reason => error.set(String(reason)));
  });
  return <View style={{ flex: 1, padding: 20, backgroundColor: colorScheme() === "dark" ? "#19191c" : "#faf9f7" }}>
    <Scroll style={{ flex: 1 }}><Files client={Personal} files={files()} /></Scroll><Text>{error()}</Text>
  </View>;
}
mount(Preview);
