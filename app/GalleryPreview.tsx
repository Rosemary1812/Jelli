import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Jelli } from "jelli/native";
import { Files } from "./Media";
import type { MediaFile } from "./media-data";
import wide from "./gallery-fixtures/wide.png";
import portrait from "./gallery-fixtures/portrait.png";

const images: MediaFile[] = [wide, portrait].map((asset, n) => ({
  id: String(n), kind: "image", name: n ? "portrait.png" : "wide.png", path: asset.url, size: 0,
}));
function Preview() {
  const compact = signal(false), group = signal("pair");
  return <View style={{ flex: 1, padding: 24, gap: 12, backgroundColor: "#faf9f7" }}>
    <View style={{ flexDirection: "row", gap: 16 }}>
      <Button onPress={() => compact.set(!compact())}><Text>{compact() ? "Composer" : "Timeline"}</Text></Button>
      <Each of={["wide", "portrait", "pair"]}>{choice => <Button onPress={() => group.set(choice())}><Text>{choice()}</Text></Button>}</Each>
    </View>
    <Files compact={compact()} outgoing client={Jelli} files={group() === "pair" ? images : [images[group() === "wide" ? 0 : 1]]} />
  </View>;
}
mount(Preview);
