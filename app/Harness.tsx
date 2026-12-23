import { mount, signal, Storage, Text } from "nsh";
import { App } from "./JelliApp";
import { createSimulation, scenes } from "./simulation";
import options from "./harness-options.json";

mount(() => {
  const scene = signal<string[]>([]), error = signal("");
  void Storage.getItem("harness.scene").then(value => {
    const selected = value ?? options.scene;
    if (!scenes.includes(selected)) throw new Error(`未知模拟场景：${selected}`);
    scene.set([selected]);
  }).catch(e => error.set(String(e)));
  return <><If when={error()}><Text>{error()}</Text></If>
    <Each of={scene()}>{name => App({ client: createSimulation(name()), simulated: true })}</Each></>;
});
