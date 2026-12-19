import { colorScheme, type ViewStyle } from "nsh";

export const dark = () => colorScheme() === "dark";
export const c = {
  get paper() { return dark() ? "#1a1a1a" : "#fcfcfc"; },
  get sidebar() { return dark() ? "#202020" : "#f3f3f3"; },
  get card() { return dark() ? "#292929" : "#ffffff"; },
  get text() { return dark() ? "#f7f7f7" : "#252525"; },
  get muted() { return dark() ? "#bababa" : "#676767"; },
  get line() { return dark() ? "#414141" : "#e4e4e4"; },
  get bubble() { return dark() ? "#303030" : "#eeeeee"; },
  get mine() { return dark() ? "#a4a4a4" : "#494949"; },
  get mineText() { return dark() ? "#161616" : "#ffffff"; },
  get accent() { return dark() ? "#efefef" : "#1c1c1c"; },
  get onAccent() { return dark() ? "#171717" : "#ffffff"; },
  get accentHover() { return dark() ? "#d6d6d6" : "#393939"; },
  get well() { return dark() ? "#202020" : "#eeeeee"; },
  get lift() { return dark() ? "#424242" : "#ffffff"; },
  get selected() { return dark() ? "#494949" : "#e5e5e5"; },
  get rosterSelected() { return dark() ? "#303034" : "#eeedeb"; },
  get rosterHover() { return dark() ? "#272727" : "#f2f2f2"; },
  get rosterMuted() { return dark() ? "#aaa6ae" : "#89838b"; },
};
export const row: ViewStyle = { flexDirection: "row", alignItems: "center", gap: 8 };

export const profile = {
  get background() { return dark() ? c.sidebar : "#f5f5f5"; },
  get text() { return dark() ? c.text : "#1c1c1c"; },
  get muted() { return dark() ? c.muted : "#1c1c1cad"; },
  get line() { return dark() ? c.line : "#1c1c1c14"; },
};
