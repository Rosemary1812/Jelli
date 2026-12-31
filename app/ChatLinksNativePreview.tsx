import { Jelli } from "jelli/native";
import { mount, View } from "nsh";
import { AgentMarkdown, BubbleBody } from "./ChatBubble";

function Preview() {
  return <View>
    <BubbleBody openLocalLink={Jelli.openLocalLink} user={false} streaming={false} size={15} text={"[Source](https://example.com/path?q=1#part)\n\nhttp://example.org/plain\n\n[Local](file:///tmp/jelli-missing-2dd61bf2-%E4%B8%AD%E6%96%87%20report.md)\n\n[Absolute](</tmp/中文 资料/index.md>)\n\n[Forbidden](javascript:alert)"} />
    <AgentMarkdown openLocalLink={Jelli.openLocalLink} size={14} text="[Task result](https://example.com/task)" />
  </View>;
}
mount(Preview);
