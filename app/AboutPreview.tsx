import { mount, signal, View } from "nsh";
import { Button } from "nsh/base";
import { About } from "./About";

function Preview() {
  const shown = signal(true);
  return <View style={{ flex: 1 }}>
    <Button accessibilityLabel="Hide" onPress={() => shown.set(false)} style={{ height: 32 }} />
    <If when={shown()}><About width={608} height={640} /></If>
  </View>;
}
mount(Preview);
