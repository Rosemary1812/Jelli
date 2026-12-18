import { Personal } from "personal/native";
import { colorScheme, mount, Scroll, setColorScheme, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { GenUI } from "./GenUI";

function Preview() {
  const narrow = signal(false), mode = signal("ready");
  const html = `<html><body><h3>示例页面</h3><label>数量 <input value="2" type="number" style="width:60px"></label><button onclick="window.tidepool.submit('apply',{quantity:2})">提交参数</button></body></html>`;
  const content = () => ({ id: "visual-preview", agentId: "preview", session: "preview", kind: "ui", version: mode() === "unsupported" ? 2 : 1, data: JSON.stringify({title:"旅行预算与住宿安排：确认人数、日期、房型以及每位参与者的费用分摊",html:mode() === "error" ? '<script>throw new Error("示例页面无法完成计算")</script>' : html,state:{quantity:2},revision:mode()==="error" ? 2 : 1,submitted_id:mode()==="submitted" ? "done" : null}) });
  return <View style={{flex:1,padding:24,gap:16,backgroundColor:colorScheme()==="dark"?"#19191c":"#faf9f7"}}>
    <View style={{flexDirection:"row",gap:12}}><Button onPress={()=>setColorScheme(colorScheme()==="dark"?"light":"dark")}><Text style={{color:colorScheme()==="dark"?"white":"black"}}>切换明暗</Text></Button><Button onPress={()=>narrow.set(!narrow())}><Text style={{color:colorScheme()==="dark"?"white":"black"}}>切换窄宽</Text></Button></View>
    <View style={{flexDirection:"row",gap:16}}><Each of={["ready","error","submitted","unsupported"]}>{item=><Button onPress={()=>mode.set(item())}><Text style={{color:colorScheme()==="dark"?"white":"black"}}>{item()}</Text></Button>}</Each></View>
    <Scroll style={{flex:1}}><View style={{width:narrow()?320:640,maxWidth:"100%",gap:16}}><GenUI client={Personal} content={content}/></View></Scroll>
  </View>;
}
mount(Preview);
