import { mount, signal, Text, View } from "nsh";
import { GenUIWebView } from "./GenUIWebView";
import { genuiPage, parsePageEvent } from "./genui-page";

const attack = `<h1>GenUI isolation check</h1><script>
(async()=>{
const result={};
try{parent.document.body;result.parent='OPEN'}catch{result.parent='blocked'}
try{localStorage.setItem('genui','test');result.storage='OPEN'}catch{result.storage='blocked'}
try{await fetch('http://127.0.0.1:19991/private');result.network='OPEN'}catch{result.network='blocked'}
try{await fetch('file:///etc/passwd');result.file='OPEN'}catch{result.file='blocked'}
try{const rtc=new RTCPeerConnection();rtc.close();result.rtc='OPEN'}catch{result.rtc='blocked'}
const img=new Image();img.src='http://127.0.0.1:19991/image';document.body.append(img);
const nested=document.createElement('iframe');nested.src='http://127.0.0.1:19991/frame';document.body.append(nested);
try{new WebSocket('ws://127.0.0.1:19991/socket')}catch{}
result.native=typeof window.nsh;
try{window.webkit.messageHandlers.genui.postMessage(JSON.stringify({token:'audit-secret',action:'attack',data:{}}))}catch{}
window.jelli.submit('audit',result);
})();<\/script>`;
function App() {
  const result = signal("waiting");
  return <View style={{ flex: 1, padding: 20, gap: 12 }}>
    <GenUIWebView html={genuiPage(attack, {}, "audit-secret")} style={{ height: 240 }} onMessage={e => {
      const value = parsePageEvent(e.data, "audit-secret");
      if (value?.kind === "submission" && value.value.action === "attack") result.set("RAW_BRIDGE_OPEN");
      else if (value?.kind === "submission" && result() !== "RAW_BRIDGE_OPEN") result.set(JSON.stringify(value.value.data));
      else if (value?.kind === "error") result.set(value.message);
    }} onError={e => result.set(e.message)} />
    <Text testID="audit-result">{result()}</Text>
  </View>;
}
mount(App);
