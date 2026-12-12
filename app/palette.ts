import { colorScheme, type ViewStyle } from "nsh";

export const dark = () => colorScheme() === "dark";
export const c = {
  get paper() { return dark() ? "#19191c" : "#faf9f7"; },
  get sidebar() { return dark() ? "#202023" : "#f3f3f3"; },
  get card() { return dark() ? "#242428" : "#ffffff"; },
  get text() { return dark() ? "#eeeeee" : "#262529"; },
  get muted() { return dark() ? "#a3a0aa" : "#89838b"; },
  get line() { return dark() ? "#38363d" : "#e9e6e8"; },
  get bubble() { return dark() ? "#303034" : "#eeedeb"; },
  accent: "#3566f0",
};
export const row: ViewStyle = { flexDirection: "row", alignItems: "center", gap: 8 };
