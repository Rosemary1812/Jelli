export type Submission = { action: string; data: unknown };

export type PageEvent = { kind: "submission"; value: Submission } | { kind: "error"; message: string };

export function parsePageEvent(raw: string, token: string): PageEvent | null {
  if (raw.length > 32768) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || !("token" in value) || value.token !== token
      ) return null;
    if ("error" in value && typeof value.error === "string") return { kind: "error", message: value.error.slice(0, 300) };
    if (!("action" in value) || typeof value.action !== "string"
      || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(value.action)
      || !("data" in value)) return null;
    return { kind: "submission", value: { action: value.action, data: value.data } };
  } catch { return null; }
}

function scriptJSON(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

// The generated document never shares an origin with the trusted outer page.
// Its inherited CSP cannot be relaxed by adding or removing its own meta tags.
export function genuiPage(html: string, state: unknown, token: string): string {
  const bridge = `<!doctype html><meta charset="utf-8"><script>window.addEventListener('error',e=>parent.postMessage({kind:'jelli-error',message:String(e.message).slice(0,300)},'*'));window.addEventListener('unhandledrejection',()=>parent.postMessage({kind:'jelli-error',message:'页面操作失败'},'*'));Object.defineProperty(window,'jelli',{value:Object.freeze({state:${scriptJSON(state)},submit(action,data){parent.postMessage({kind:'jelli-submit',action,data},'*')}})});Object.defineProperty(window,'tidepool',{value:window.jelli});<\/script>`;
  return pageDocument(bridge + html, `const token=${scriptJSON(token)};
window.addEventListener('message',event=>{if(event.source!==frame.contentWindow)return;const v=event.data;
if(!v)return;if(v.kind==='jelli-error'&&typeof v.message==='string'){window.nsh.postMessage(JSON.stringify({token,error:v.message.slice(0,300)}));return;}
if(v.kind!=='jelli-submit'||typeof v.action!=='string')return;
try{const raw=JSON.stringify({token,action:v.action,data:v.data});if(raw.length<=32768)window.nsh.postMessage(raw)}catch{}});
let rtcAvailable=false;try{const rtc=new RTCPeerConnection();rtc.close();rtcAvailable=true}catch{}
if(rtcAvailable){window.nsh.postMessage(JSON.stringify({token,error:'当前 WebKit 未禁用实时网络连接，页面已阻止加载'}));return;}
`);
}

export function offlinePage(html: string, state: unknown): string {
  const bridge = `<!doctype html><meta charset="utf-8"><script>Object.defineProperty(window,'jelli',{value:Object.freeze({state:JSON.parse(${scriptJSON(JSON.stringify(state ?? null))}),submit(){}})});Object.defineProperty(window,'tidepool',{value:window.jelli});<\/script>`;
  return pageDocument(bridge + html, "");
}

function pageDocument(source: string, host: string): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'self'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body,iframe{margin:0;width:100%;height:100%;border:0}body{overflow:hidden}${host ? "" : "body{display:flex;flex-direction:column}iframe{flex:1;min-height:0}header{padding:8px;text-align:center;font:14px system-ui;background:#f5f5f7;color:#444}"} </style></head><body>
${host ? "" : "<header>离线副本 · 可在本地交互，无法提交到原会话</header>"}
<iframe id="page" sandbox="allow-scripts" allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"></iframe>
<script>(()=>{const frame=document.getElementById('page');${host}
frame.srcdoc=${scriptJSON(source)};})();<\/script></body></html>`;
}
