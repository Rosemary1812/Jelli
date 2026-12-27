import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { transformSync, transformFromAstSync } from "@babel/core";
import solid from "babel-preset-solid";
import ts from "@babel/preset-typescript";

const here = dirname(fileURLToPath(import.meta.url));
const [out = join(here, "dist"), root = resolve(here, "../..")] =
  process.argv.slice(2);
const app = resolve(root, "app");
const entry = join(app, "App.tsx");
const result = await build({
  entryPoints: [entry],
  tsconfigRaw: {},
  loader: { ".svg": "text" },
  bundle: true,
  write: false,
  minify: true,
  platform: "browser",
  conditions: ["browser"],
  nodePaths: [join(here, "node_modules")],
  plugins: [
    {
      name: "jelli",
      setup(b) {
        b.onResolve({ filter: /^jelli-simulation$/ }, () => ({
          path: join(app, "simulation.ts"),
        }));
        b.onResolve({ filter: /^nsh(\/(desktop|base))?$/ }, () => ({
          path: join(here, "bridge.tsx"),
        }));
        b.onResolve({ filter: /^jelli\/native$/ }, () => ({
          path: join(here, "fixture.tsx"),
        }));
        b.onLoad({ filter: /\.tsx$/ }, (args) => ({
          contents: compile(readFileSync(args.path, "utf8"), args.path),
          loader: "js",
        }));
      },
    },
  ],
});
function compile(code, filename) {
  const tagged = transformSync(code, {
    filename,
    babelrc: false,
    configFile: false,
    ast: true,
    code: false,
    presets: [ts],
    plugins: [
      () => ({
        visitor: {
          JSXOpeningElement(path) {
            const node = path.node;
            if (
              !filename.startsWith(app + "/") ||
              ![
                "View",
                "Text",
                "TextView",
                "Scroll",
                "List",
                "Dialog",
                "Input",
                "RichEditor",
                "Button",
                "Select",
                "Switch",
                "Slider",
                "Canvas",
              ].includes(node.name.name)
            )
              return;
            const n = node.loc.start.line;
            node.attributes.push({
              type: "JSXAttribute",
              name: { type: "JSXIdentifier", name: "source" },
              value: {
                type: "StringLiteral",
                value: "app/" + filename.slice(app.length + 1) + ":" + n,
              },
            });
          },
        },
      }),
    ],
  });
  const compiled = transformFromAstSync(tagged.ast, code, {
    filename,
    babelrc: false,
    configFile: false,
    presets: [solid],
  }).code;
  return filename.startsWith(app + "/")
    ? 'import {If,Each} from "nsh";' + compiled
    : compiled;
}
const js = result.outputFiles[0].text.replaceAll(/<\/script/gi, "<\\/script");

const scenes = [
  ["chat", "聊天与侧边栏"],
  ["compact", "收起侧栏", "收起侧栏"],
  ["settings", "应用设置", "设置"],
  ["search", "工作区搜索", "搜索工作区"],
  ["profile", "助手面板", "打开助手面板"],
  ["identity", "编辑助手", "编辑助手"],
  ["empty", "新对话", null, 480],
  ["setup-0", "首次连接"],
  ["setup-1", "未检测到工具", null, 640],
  ["setup-2", "首次连接失败", null, 640],
  ["create", "新建 Agent 与模型选择", "新建 Agent"],
  ["retry", "未发出与重试"],
  ["task", "委派任务状态"],
  ["approval", "多项审批"],
  ["files", "文件消息"],
  ["created", "对话中创建 Agent"],
];
const commit = spawnSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], {
  encoding: "utf8",
}).stdout?.trim();
const frames = scenes.map(([id, title, action, width = 1100]) => ({
  id,
  title,
  width,
  height: 780,
  html: `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'"><title>水母 · ${title} · 示例数据</title><style>*{box-sizing:border-box;min-width:0;min-height:0}body{margin:0;font:14px -apple-system,BlinkMacSystemFont,system-ui}button,input,textarea{background:transparent;font:inherit;border:none;padding:0;text-align:inherit;resize:none}[data-box-none] > *:not([style*="pointer-events: none"]){pointer-events:auto}button:enabled{cursor:pointer}button:focus-visible{outline:2px solid #3566f0}input,textarea{outline:none}.preview-rich-editor .ProseMirror{outline:none;white-space:pre-wrap;overflow-wrap:anywhere;min-height:1em}.preview-rich-editor .ProseMirror p{margin:0}.preview-rich-editor .ProseMirror-selectednode{outline:1px solid currentColor}#app{height:100vh;display:flex;flex-direction:column}::-webkit-scrollbar{width:0}</style><div id="app"></div><script>window.board=${JSON.stringify({ id, action, width })};${js}</script>`,
}));
const revision = createHash("sha256")
  .update(JSON.stringify(frames))
  .digest("hex")
  .slice(0, 10);
mkdirSync(out, { recursive: true });
const manifest = {
  title: ["水母", "前端画布", commit].filter(Boolean).join(" · "),
  revision,
  description:
    "设计预览 · 真实前端组件 · 示例数据 · 浏览器适配，操作仅在画板内模拟",
  frames: frames.map(({ html, ...frame }) => {
    const file = frame.id + ".html";
    writeFileSync(join(out, file), html);
    return { ...frame, file };
  }),
};
writeFileSync(
  join(out, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
