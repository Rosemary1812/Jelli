import { mount, View } from "nsh";
import { AgentMarkdown, BubbleBody } from "./ChatBubble";

function Preview() {
  return <View>
    <BubbleBody user={false} streaming={false} size={15} text={"[Source](https://example.com/path?q=1#part)\n\nhttp://example.org/plain\n\n[Local](file:///tmp/report.pdf)"} />
    <AgentMarkdown size={14} text="[Task result](https://example.com/task)" />
  </View>;
}
mount(Preview);
