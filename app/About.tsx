import { Canvas, computed, effect, linkedSignal, openUrl, Path2D, reduceMotion, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { currentWindow } from "nsh/desktop";
import { c, dark, row } from "./palette";
import { markGithub16 } from "./vendor/octicons/paths";
import manifest from "./nsh.json";

// Vector outlines from docs/images/jelli.svg, kept separate so the mascot can float.
const body = new Path2D("M-89 9 C-89 -42 -68 -89 0 -89 S89 -42 89 9 Q89 30 103 44 C121 63 86 78 67 71 C43 62 47 97 15 90 C-5 86 -5 69 -24 81 C-52 99 -57 66 -72 67 C-106 70 -122 43 -104 36 Q-89 31 -89 9Z");
const eye = new Path2D("M0 -21a11 21 0 1 0 0 42a11 21 0 1 0 0 -42Z");
const word = new Path2D("M5 40 Q-4 12 55 12 Q99 12 99 38 L99 92 C99 169 -13 155 -3 103 C0 78 40 84 36 108 C30 144 57 142 56 111 L54 32 C53 6 17 74 5 40Z M180 109 C187 144 104 161 104 97 C104 30 195 45 179 93 Q176 101 139 102 Q153 123 180 109Z M137 92 Q159 89 151 69 Q138 57 137 92Z M276 80 C276 58 312 49 312 74 L316 124 Q319 139 296 139 Q274 139 276 119Z M295 11a21 21 0 1 0 0 42a21 21 0 1 0 0 -42Z");
const letterL = new Path2D("M185 33 Q186 8 212 8 Q227 8 222 47 Q216 98 225 126 Q226 140 201 139 Q183 140 185 108Z");
const repository = "https://github.com/Rosemary1812/Jelli";
const links = [
  { label: "GitHub", url: repository, icon: new Path2D(markGithub16) },
  { label: "Guide", url: repository + "/blob/main/docs/guide.md", icon: new Path2D("M1 3Q4 1 8 3Q12 1 15 3V14Q12 12 8 14Q4 12 1 14ZM8 3V14") },
  { label: "Feedback", url: repository + "/issues", icon: new Path2D("M8 1a7 7 0 1 0 0 14a7 7 0 1 0 0 -14ZM8 5V9M8 11V11.2") },
];

function Ripples(p: { width: number }) {
  const window = currentWindow();
  const live = computed(() => !reduceMotion() && (window.state()?.visible ?? true) && !window.state()?.minimized);
  const time = signal(0);
  const lift = linkedSignal(() => { live(); return 0; });
  let nearby = false;
  effect(() => {
    if (!live()) return;
    let previous = Date.now();
    const timer = setInterval(() => {
      const now = Date.now(), dt = Math.max(0, Math.min(100, now - previous));
      previous = now;
      time.update(t => t + dt);
      lift.update(y => y + ((nearby ? 7 : 0) - y) * (1 - Math.exp(-dt / 145)));
    }, 1000 / 24);
    return () => clearInterval(timer);
  });
  return <View testID="about-mascot" role="image" accessibilityLabel="Jelli" onMouseEnter={() => { nearby = true; }}
    onMouseLeave={() => { nearby = false; }} style={{ width: p.width, height: p.width * .59 }}>
    <Canvas style={{ width: p.width, height: p.width * .59 }} draw={ctx => {
      ctx.save();
      ctx.scale(p.width / 400, p.width / 400);
      ctx.translate(200, 117);
      const phase = time() * Math.PI / 14000;
      ctx.strokeStyle = dark() ? "#9eb4d044" : "#8195ad57";
      ctx.lineWidth = .65;
      for (let i = 0; i < 27; i++) {
        ctx.beginPath();
        for (let j = 0; j < 96; j++) {
          const a = j * Math.PI / 48;
          const r = 1 + .076 * Math.sin(3 * a + i * .105 + phase) + .045 * Math.sin(5 * a - i * .085 - phase);
          const x = (111 + i * 1.34) * r * Math.cos(a), y = (72 + i * 1.05) * r * Math.sin(a);
          if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      }
      ctx.translate(0, -lift());
      ctx.rotate(-13 * Math.PI / 180);
      ctx.scale(.454, .454);
      ctx.fillStyle = c.text;
      ctx.fill(body);
      ctx.fillStyle = c.paper;
      ctx.translate(-17, -12);
      ctx.fill(eye);
      ctx.translate(45, 0);
      ctx.fill(eye);
      ctx.restore();
    }} />
  </View>;
}

export function About(p: { inset?: number; width: number; height: number }) {
  const error = signal("");
  async function visit(url: string) {
    error.set("");
    try {
      if ((await openUrl(url)).opened) return;
    } catch {}
    error.set("Could not open this link. Check your default browser.");
  }
  const button = { ...row, paddingHorizontal: 8, height: 32, borderRadius: 7 };
  return <Scroll style={{ flex: 1 }} contentStyle={{ paddingHorizontal: p.inset, alignItems: "center", paddingTop: Math.max(0, Math.min(24, p.height - 600)), paddingBottom: 12 }}>
    <Ripples width={Math.min(400, p.width)} />
    <View role="image" accessibilityLabel="Jelli · 水母" style={{ marginTop: 5 }}>
      <Canvas style={{ width: 103, height: 51 }} draw={ctx => {
        ctx.save();
        ctx.translate(3, 2.5);
        ctx.scale(.305, .305);
        ctx.fillStyle = c.text;
        ctx.fill(word);
        ctx.fill(letterL);
        ctx.translate(45, 0);
        ctx.fill(letterL);
        ctx.restore();
      }} />
    </View>
    <Text style={{ marginTop: 13, fontFamily: "Bradley Hand", fontSize: 19, lineHeight: 24, textAlign: "center", color: c.muted }}>A personal workspace for local AI agents.</Text>
    <View style={{ ...row, marginTop: 4, gap: 0, justifyContent: "center", flexWrap: "wrap" }}>
      <Text style={{ fontSize: 13, color: c.muted }}>Made by</Text>
      <Button accessibilityLabel="Rosemary1812" onPress={() => { void visit("https://github.com/Rosemary1812"); }}
        style={{ ...button, paddingHorizontal: 4 }} hoverStyle={{ backgroundColor: c.bubble }}>
        <Text style={{ fontFamily: "Bradley Hand", fontSize: 16, color: c.text }}>Rosemary1812</Text>
      </Button>
      <Text style={{ fontSize: 13, color: c.muted }}>{`   ·   Version ${manifest.version}`}</Text>
    </View>
    <View style={{ ...row, width: Math.min(414, p.width), borderTopWidth: 1, borderColor: c.line, paddingTop: 16,
      marginTop: p.height < 600 ? 20 : 45, justifyContent: "space-around", flexWrap: "wrap" }}>
      <Each of={links}>{link => <Button accessibilityLabel={link().label} onPress={() => { void visit(link().url); }}
        style={button} hoverStyle={{ backgroundColor: c.bubble }}>
        <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
          if (link().label === "GitHub") { ctx.fillStyle = c.muted; ctx.fill(link().icon); }
          else { ctx.strokeStyle = c.muted; ctx.lineWidth = 1.3; ctx.lineCap = "round"; ctx.stroke(link().icon); }
        }} />
        <Text style={{ fontSize: 14, color: c.text }}>{link().label}</Text>
      </Button>}</Each>
    </View>
    <If when={!!error()}><Text style={{ fontSize: 13, color: c.muted }}>{error()}</Text></If>
  </Scroll>;
}
