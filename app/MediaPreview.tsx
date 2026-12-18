import { mount, Scroll, View } from "nsh";
import { Files } from "./Media";
import { Personal } from "personal/native";
import { effect, signal, Text } from "nsh";
import { parseFiles } from "./media-data";
function Preview() {
  const data = signal(""), error = signal("");
  effect(() => { void Personal.snapshot("").then(s => { const record=s.messages.flatMap(m=>m.content).filter(c=>c.kind==="files").at(-1); if(record) data.set(record.data); }).catch(e=>error.set(String(e))); });
  return <View style={{ flex: 1, padding: 20, backgroundColor: "#faf9f7" }}><If when={data()}><Scroll style={{ flex: 1 }}><Files client={Personal} files={parseFiles(data())} /></Scroll></If><Text>{error()}</Text></View>;
}
mount(Preview);
