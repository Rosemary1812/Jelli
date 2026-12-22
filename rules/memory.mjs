// Rust holds its workspace edit lock for this entire read/prepare/commit operation.
import { ArchivedRecords } from "./archived-records.mjs";
import { createHash } from "node:crypto";

function timestamp(raw) {
  const numeric = typeof raw === "number" || /^\d+$/.test(raw);
  return new Date(numeric ? Number(raw) * (Number(raw) < 1e12 ? 1000 : 1) : raw).toISOString();
}
async function prepare({agent_id,session_id,text,source,message,records}) {
  if (typeof agent_id !== "string" || !agent_id.trim() || typeof session_id !== "string" || !session_id.trim()) {
    throw new Error("缺少 Agent 或会话身份");
  }
  if (message?.role !== "user" || !message.id || !Number.isSafeInteger(message.seq) || message.seq < 1 ||
      typeof source !== "string" || !source.trim() || typeof message.text !== "string" || !message.text.includes(source)) {
    throw new Error("记忆来源必须是该 Agent 对话中一条真实用户消息的原文");
  }
  if (!Array.isArray(records)) throw new Error("缺少已保存的记忆记录");
  const conversation = 'agent-' + agent_id;
  const ref = 'personal-message:' + encodeURIComponent(conversation) + ':' + message.seq;
  const occurred_at = timestamp(message.at);
  const actor = {product_domain:"personal",user_space_id:conversation,agent_id,session_id,role:"main"};
  const journal = Object.create(null);
  for (const record of records) {
    if (record.user_space_id !== conversation || record.contributor_agent_id !== agent_id) throw new Error("记忆记录不属于当前 Agent");
    journal[record.id] = JSON.stringify(record);
  }
  const key = createHash("sha256").update(JSON.stringify([agent_id, message.id])).digest("hex");
  const previous = records.find(record => record.key === key);
  if (previous) {
    if (previous.content !== text || previous.sources[0]?.ref !== ref || previous.sources[0]?.occurred_at !== occurred_at) {
      throw new Error("此来源已绑定另一条事实，请使用新的明确用户消息");
    }
    return previous;
  }
  let prepared;
  const lifecycle = {async call(method,params) {
    if (method === "host.service.call" && params.service === "host.file-lock") {
      if (params.method === "acquire") return {lock_id:"workspace-transaction"};
      if (params.method === "release") return {};
    }
    if (method === "host.session.context" && params.session_id === session_id) return actor;
    if (method === "host.storage.keys") return {keys:[]};
    if (method === "host.storage.get") return {value:null};
    throw new Error("Unsupported memory service " + method);
  }};
  const authority = {
    async context(id) { if (id !== session_id) throw new Error("session mismatch"); return actor; },
    async evidence(id, candidate) {
      if (id !== session_id || candidate !== ref) throw new Error("unbound memory source");
      return {ref,occurred_at};
    },
    async records() { return {records:journal}; },
    async operation() { return null; },
    async commit(id, write) {
      if (id !== session_id || write.expected !== (journal[write.key] ?? null)) throw new Error("memory revision_conflict");
      prepared = JSON.parse(write.value);
      return {swapped:true, value:write.value};
    }
  };
  const storage = new ArchivedRecords(conversation,lifecycle,"personal",authority);
  await storage.invoke("create", {key, expected_revision:0,content:text,evidence:"explicit",sources:[{kind:"message",ref}]},
    session_id,lifecycle,{signal:new AbortController().signal, executionId:message.id});
  if (!prepared) throw new Error("记忆没有生成可保存记录");
  return prepared;
}
try {
  let raw="";
  for await (const chunk of process.stdin) raw += chunk;
  const record = await prepare(JSON.parse(raw));
  console.log(JSON.stringify({ok:true,record}));
} catch(error) {
  console.log(JSON.stringify({ok:false,error:error.message}));
}
