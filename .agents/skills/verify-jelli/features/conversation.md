# Conversation and replies

Chat with an assistant and open a reply thread attached to a message.

## Sub-features

- Send a message, observe the reply, open and close a quoted reply, retain drafts when switching contexts.

## How to get to it (user POV)

Select an assistant, use `给<name>发消息` and the send button. On an existing message choose `引用回复` or its reply count.

## Driving it with native computer use

Preconditions: the assistant is connected and `setup` is ready for sending; an existing message is needed for the reply path. Inspect the tree, select `引用回复`, and verify the `引用回复` panel shows the selected message. Close with `关闭引用回复` or `返回主对话` and verify the main conversation returns. For a live send, enter a harmless test prompt and confirm both its visible message and the assistant's response. Reopen the chat to check persistence when requested.

### Slash commands

In a ready Codex or Pi conversation, type `/` in the composer, use Down then Enter to open chat permissions, and dismiss the popover. Type `/m` and press Enter: the model picker should show the active engine's model list, with no new chat turn. ACP peers do not unconditionally support model discovery, so only `/permissions` is offered there. Repeat in a quoted reply: the first Escape hides suggestions without closing the thread or erasing its draft. In an isolated workspace, check that a URL, `/tmp/example`, and an exact command dismissed with Escape can still be sent as text.

## Gotchas

A real send adds a durable message and can consume model credits. When migration or sign-in is needed, report the blocked send and test the read-only reply path if available. Avoid copying private conversation content into public evidence.
