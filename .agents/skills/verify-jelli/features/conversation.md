# Conversation and replies

Chat with an assistant and open a reply thread attached to a message.

## Sub-features

- Send a message, observe the reply, open and close a quoted reply, retain drafts when switching contexts.

## How to get to it (user POV)

Select an assistant, use `给<name>发消息` and the send button. On an existing message choose `引用回复` or its reply count.

## Driving it with native computer use

Preconditions: the assistant is connected and `setup` is ready for sending; an existing message is needed for the reply path. Inspect the tree, select `引用回复`, and verify the `引用回复` panel shows the selected message. Close with `关闭引用回复` or `返回主对话` and verify the main conversation returns. For a live send, enter a harmless test prompt and confirm both its visible message and the assistant's response. Reopen the chat to check persistence when requested.

### Skill references

In an isolated workspace with skills available to the selected Agent, type `/` at the beginning of a line. Filter by a keyword, then choose a skill with the pointer or ↑/↓ and Enter. Verify its reference is in the draft and the message count is unchanged. Continue typing, explicitly send, and check the received reference and body. Repeat inside a quoted reply; Escape should hide the choices without closing the thread or erasing its draft. Switch to an Agent with no skills: there must be no previous Agent’s choices, model or permission actions. Verify paths and URLs send as ordinary text.

## Gotchas

A real send adds a durable message and can consume model credits. When migration or sign-in is needed, report the blocked send and test the read-only reply path if available. Avoid copying private conversation content into public evidence.
