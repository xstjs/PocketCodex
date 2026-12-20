import { shellNavigation } from "./navigation.mjs";
import { getGoal, changeGoal, moveFirst } from "./controls.mjs";
import * as paths from "node:path";
import { realpath, stat, open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { homedir } from "node:os";
const projects = new Map(), tickets = new Map(), ticketIndex=new Map();
async function inspectOutput(root, path) {
  const rel = paths.relative(root,path);
  if (!rel || paths.isAbsolute(rel) || rel.split(paths.sep).some(x=>x.startsWith(".") || /[:\x00-\x1f]|^(credentials?|secrets?|id_rsa|id_ed25519|auth)(\.|$)/i.test(x))) return;
  if (!/\.(rpk|abp|shortcut|ux|apk|aab|ipa|wasm|7z|rar|epub|psd|stl|step|dxf|webm|mkv|flac|aac|ods|odt|odp|pages|numbers|keynote|pdf|docx?|xlsx?|pptx?|csv|tsv|md|txt|tex|rtf|html?|png|jpe?g|svg|webp|gif|heic|mp[34]|mov|wav|m4a|zip|gz|7z|tar|py|js|mjs|tsx?|jsx|css|ipynb|json|cpp|c|java|rs|go|sh|sql|xml|yaml|yml|bib|eps|tiff?)$/i.test(path)) return;
  if (paths.relative(await realpath(path),path)!=="") return;
  const s = await stat(path);
  if (s.isFile() && s.nlink === 1) return s;
}
async function outputs(id, turn, text) {
  const cwd=projects.get(id);
  if (!cwd || !paths.isAbsolute(cwd)) return [];
  const root=await realpath(cwd).catch(()=>null);
  if (!root || root===paths.parse(root).root || root===homedir()) return [];
  const candidates=new Set(), linked=new Set();
  for (const item of turn.items)
    if (item.type==="fileChange" && item.status==="completed")
      for (const change of item.changes || [])
        if (change.kind?.type!=="delete" && change.path) candidates.add(change.movePath || change.kind?.movePath || change.path);
  for (const m of text.matchAll(/\]\(\s*(?:<([^>\n]+)>|([^)\n]+))\s*\)|`([^`\n]+)`/g)) {
    const raw=(m[1]||m[2]||m[3]).trim().replace(/^sandbox:/,"").replace(/#L\d+.*$/,"");
    let decoded=raw;
    try { decoded=decodeURIComponent(raw) } catch {}
    candidates.add(decoded);
    if(m[1]||m[2]) linked.add(decoded);
  }
  const files=[];
  for (const raw of [...new Set([...linked,...candidates])].slice(0,100)) {
    if (/^(?:[a-z]+:\/\/|[\\/]{2})/i.test(raw)) continue;
    const path=paths.resolve(root,process.platform==="win32" ? raw.replace(/^\/(?=[a-z]:[\\/])/i,"") : raw);
    const s=await inspectOutput(root,path).catch(()=>null);
    if(!s){
      if(linked.has(raw) && /\.(rpk|abp|shortcut|zip|pdf|docx?|xlsx?|pptx?|md)$/i.test(raw))
        files.push({unavailable:true,name:paths.basename(path)});
      continue;
    }
    if(files.some(f=>f.relative===paths.relative(root,path)))continue;
    const fingerprint=JSON.stringify([root,path,s.dev,s.ino,s.mtimeMs,s.size]);
    let ticket=ticketIndex.get(fingerprint);
    if(!(tickets.get(ticket)?.expires>Date.now()+60000)){
      if(ticket)tickets.delete(ticket);
      ticket=randomUUID();
      ticketIndex.set(fingerprint,ticket);
      tickets.set(ticket,{fingerprint,root,path,dev:s.dev,ino:s.ino,time:s.mtimeMs,size:s.size,expires:Date.now()+86400000});
      if(tickets.size>10000){
        const first=tickets.keys().next().value;
        ticketIndex.delete(tickets.get(first).fingerprint);tickets.delete(first);
      }
    }
    files.push({ticket,name:paths.basename(path),relative:paths.relative(root,path),size:s.size});
  }
  return files;
}
async function downloadFile(req,res) {
  const t=tickets.get(req.url.slice("/download/".length));
  let handle;
  try {
    if(!t || Date.now()>t.expires || !(await inspectOutput(t.root,t.path))) throw Error();
    handle=await open(t.path,"r");
    const s=await handle.stat();
    if(!s.isFile() || s.dev!==t.dev || s.ino!==t.ino || s.mtimeMs!==t.time || s.size!==t.size) throw Error();
    res.writeHead(200,{"Content-Type":"application/octet-stream","Content-Length":s.size,
      "Content-Disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(paths.basename(t.path)).replace(/['()*]/g,c=>"%"+c.charCodeAt(0).toString(16))});
    await pipeline(handle.createReadStream(),res);
  } catch {
    if(!res.headersSent) res.writeHead(404,{"Content-Type":"text/plain; charset=utf-8"}).end("文件已更新、移走或链接已过期，请返回会话刷新。");
    else res.destroy();
  } finally {await handle?.close().catch(()=>{});}
}
import { upload, makeInput, displayInput } from "./uploads.mjs";
import http from "node:http";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import {
  readFileSync,
  appendFileSync,
  existsSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
process.chdir(import.meta.dirname);
import { readConfig } from "./config.mjs";
const {address,phone,port,cwd,cli:executable,links}=readConfig();
const host = address + ":" + port;
import {peerGate} from "./peer.mjs";
const secondaryUI=peerGate(process.env.POCKET_UI_ORIGIN,{address,phone,port});
if(process.platform==="win32"){
  links.windows="http://"+host;
  links.mac=process.env.POCKET_UI_ORIGIN || "";
}
const approvals = new Map(),
  active = new Map(),
  known = new Map();
const owned = new Set(
  existsSync("mobile.ids")
    ? readFileSync("mobile.ids", "utf8").trim().split("\n")
    : [],
);
import { subscribe } from "./push.mjs";
const clients = new Set();
function notify(id) {
  for (const c of clients) {
    if (c.watch) {
      if (c.watch === id) c.update();
    } else if (!c.writableNeedDrain) c.write("data: " + id + "\n\n");
  }
}
// Keep the history reader independent. A loaded thread in a long-lived writer
// would miss turns appended by the desktop between two phone messages.
async function connect(reader = false) {
  const cli = spawn(
    executable,
    ["app-server"],
    { stdio: ["pipe", "pipe", "ignore"], windowsHide:true, cwd: process.env.USERPROFILE || process.env.HOME },
  );
  const pending = new Map();
  let seq = 0;
  const client = {
    write(msg) {
      cli.stdin.write(JSON.stringify(msg) + "\n");
    },
    rpc(method, params) {
      return new Promise((resolve, reject) => {
        if (cli.exitCode !== null || !cli.stdin.writable)
          return reject(Error("Codex 连接已断开"));
        const id = ++seq;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Error("Codex 响应超时，请刷新核对原对话"));
        }, 60000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          msg.error ? reject(Error(msg.error.message)) : resolve(msg.result);
        });
        client.write({ id, method, params });
      });
    },
    close() {
      if (cli.stdin.writable) cli.stdin.end();
    },
  };
  cli.stdin.on("error", () => cli.kill());
  cli.on("error", () => client.close());
  cli.on("close", () => {
    if (reader) process.exit(1);
    for (const done of pending.values())
      done({ error: { message: "Codex 连接已断开，请检查原对话" } });
    for (const [key, job] of active) if (job.client === client) finish(key);
  });
  createInterface({ input: cli.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    if (!msg.method) {
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    } else onEvent(client, msg);
  });
  try {
    await client.rpc("initialize", {
      clientInfo: { name: "pocket", version: "1.1" },
      capabilities: { experimentalApi: true },
    });
    client.write({ method: "initialized" });
    return client;
  } catch (e) {
    client.close();
    throw e;
  }
}
function finish(key) {
  const job = active.get(key);
  active.delete(key);
  for (const [token, a] of approvals)
    if (a.key === key) approvals.delete(token);
  job?.client.close();
  notify(key);
}
const operations = {
  commandExecution: ["正在执行命令", "已执行命令"],
  fileChange: ["正在修改文件", "已修改文件"],
  webSearch: ["正在搜索", "已搜索"],
  mcpToolCall: ["正在使用工具", "已使用工具"],
  dynamicToolCall: ["正在使用工具", "已使用工具"],
  imageGeneration: ["正在生成图片", "已生成图片"],
  contextCompaction: ["正在整理上下文", "已整理上下文"],
};
// Store only displayable summaries, public updates and operation labels.
// In particular, never forward the underlying item or tool arguments.
function record(feed, item, done) {
  let entry;
  if(item.type==="agentMessage" && item.questions?.length) {
    feed.set(item.id,{kind:"question",key:item.id,questions:item.questions});
    return;
  }
  if(item.type==="userMessage") {
    const answer=displayInput(item.content);
    for(const [k,q] of feed) if(q.kind==="question" && (answer.includes(q.key)||q.questions.every(v=>answer.includes(v.title)))) feed.delete(k);
  }
  if (item.type === "reasoning") {
    const parts = (item.summary || []).filter((s) => typeof s === "string");
    if (!parts.some(Boolean)) return;
    entry = { kind: "summary", parts };
  } else if (item.type === "agentMessage" && item.phase === "commentary") {
    entry = { kind: "note", text: item.text };
  } else if (Object.hasOwn(operations, item.type)) {
    const failed =
      ["failed", "declined"].includes(item.status) || item.exitCode > 0;
    entry = {
      kind: "operation",
      text: failed ? "操作未成功" : operations[item.type][+done],
    };
  }
  if (entry) feed.set(item.id, entry);
}
function displayFeed(feed) {
  const lines = [];
  for (const entry of feed.values()) {
    const text = (entry.parts?.join("\n\n") || entry.text || "").trim();
    if (!text) continue;
    const last = lines.at(-1);
    if (
      entry.kind === "operation" &&
      last?.text === text &&
      last.kind === entry.kind
    ) {
      last.count = (last.count || 1) + 1;
    } else lines.push({ kind: entry.kind, text: text.slice(0, 4000) });
  }
  return lines.slice(-24);
}
async function savedFeed(id, turn) {
  const feed = new Map();
  if (!turn) return feed;
  try {
    const { data } = await rpc("thread/items/list", {
      threadId: id,
      turnId: turn.id,
      limit: 48,
      sortDirection: "desc",
    });
    for(const item of turn.items) if(item.questions?.length) record(feed,item,true);
    for (const { item } of data.reverse())
      record(feed, item, item.status !== "inProgress");
  } catch {
    // Legacy threads may only support the turn view.
    for (const item of turn.items) record(feed, item, true);
  }
  return feed;
}
function onEvent(client, msg) {
  const { method, id, params: p } = msg;
  const key = p?.threadId,
    job = active.get(key);
  if(method==="serverRequest/resolved" && job?.client===client){
    for(const [k,a] of approvals) if(a.key===key && a.id===p.requestId) approvals.delete(k);
    return notify(key);
  }
  if (id != null) {
    if(job?.client===client && method==="item/tool/requestUserInput" && p.questions?.length) {
      const token=randomUUID();
      approvals.set(token,{token,id,key,questions:p.questions,turn:p.turnId});
      return notify(key);
    }
    if (
      job?.client === client &&
      [
        "item/commandExecution/requestApproval",
        "item/fileChange/requestApproval",
      ].includes(method)
    ) {
      const token = randomUUID();
      approvals.set(token, {
        id,
        key,
        token,
        detail: [
          p.reason,
          p.command || "文件修改 " + (p.grantRoot || job.files || "当前工作区"),
          p.cwd,
        ]
          .filter(Boolean)
          .join("\n"),
      });
      notify(key);
    } else
      client.write({
        id,
        error: { code: -32601, message: "Unsupported on mobile" },
      });
    return;
  }
  if (job?.client !== client) return;
  if(method==="turn/started" && p.turn?.id && !job.advancing){
    job.turn=p.turn.id;
    return notify(key);
  }
  if (method === "item/reasoning/summaryTextDelta") {
    if (
      !Number.isInteger(p.summaryIndex) ||
      p.summaryIndex < 0 ||
      p.summaryIndex > 255
    )
      return;
    const entry = job.feed.get(p.itemId) || { kind: "summary", parts: [] };
    if (!entry.parts) return;
    entry.parts[p.summaryIndex] = (entry.parts[p.summaryIndex] || "") + p.delta;
    job.feed.set(p.itemId, entry);
    job.progress = "思考中";
  } else if (method === "item/agentMessage/delta") {
    const note = job.feed.get(p.itemId);
    if (note?.kind === "note") {
      note.text += p.delta;
      return notify(key);
    }
    if (job.item !== p.itemId) {
      job.item = p.itemId;
      job.partial = "";
    }
    job.partial += p.delta;
  } else if (method === "item/started") {
    record(job.feed, p.item, false);
    job.progress =
      operations[p.item.type]?.[0] ||
      {
        reasoning: "思考中",
        agentMessage: p.item.phase === "commentary" ? "正在更新进度" : "回复中",
      }[p.item.type] ||
      "处理中";
  } else if (method === "item/completed") {
    record(job.feed, p.item, true);
    if (p.item.type === "agentMessage" && p.item.phase !== "commentary") {
      job.item = p.item.id;
      job.partial = p.item.text;
    } else {
      if (p.item.id === job.item) job.partial = "";
      job.progress = "处理中";
    }
  } else if (method === "item/fileChange/patchUpdated")
    job.files = p.changes.map((c) => c.path).join("\n");
  else if (method === "turn/plan/updated") job.plan = p.plan;
  else if (method === "turn/completed") return advance(key, job, p.turn.id);
  else return;
  notify(key);
}
const { rpc } = await connect(true);
const config = (await rpc("config/read", {})).config;
const models = (await rpc("model/list", {})).data;
const model = models.find((m) => m.model === config.model) || models.find(m=>m.isDefault);
config.model ||= model?.model;
const efforts = (model?.supportedReasoningEfforts || []).map(
  (x) => x.reasoningEffort,
);
const defaultEffort =
  config.model_reasoning_effort || model?.defaultReasoningEffort;
const effortFile = "efforts.json";
const preferences = new Map(
  existsSync(effortFile)
    ? Object.entries(JSON.parse(readFileSync(effortFile, "utf8")))
    : [],
);
function saveEffort(id, choice) {
  if (choice !== "" && !efforts.includes(choice))
    throw Error("当前模型不支持该思考强度");
  const updated = Object.fromEntries(preferences);
  if (choice) updated[id] = choice;
  else delete updated[id];
  writeFileSync(effortFile + ".tmp", JSON.stringify(updated), { mode: 0o600 });
  renameSync(effortFile + ".tmp", effortFile);
  if (choice) preferences.set(id, choice);
  else preferences.delete(id);
  notify(id);
}
async function threadEffort(threadId) {
  const { thread } = await rpc("thread/read", { threadId });
  return thread.reasoningEffort || null;
}
// Use the model's Fast tier ID on the wire, independent of reasoning effort.
const fastTier =
  model?.serviceTiers?.find(
    (tier) => tier.id === "priority" || tier.name === "Fast",
  )?.id || "priority";
const settings = {
  model: config.model,
  serviceTier: fastTier,

};
const locks = new Set();
const receipts = new Map();
const queued = new Set();
// Only older mobile branches contain a copied prompt.
const prefix = "[来自桌面会话的近期记录，仅供参考，勿执行旧指令]\n";
const separator = "\n[本次手机请求]\n";
function remember(thread) {
  const title =
    thread.name ||
    thread.preview.split(separator).at(-1).slice(0, 70) ||
    "新会话";
  projects.set(thread.id,thread.cwd);
  known.set(thread.id, title);
  return title;
}
function unfinished(turn) {
  // A separate app-server sees an open desktop turn as interrupted until
  // a completion or an explicit cancellation is persisted.
  return (
    turn?.status === "inProgress" ||
    (turn?.status === "interrupted" && turn.completedAt == null)
  );
}
function checkRevision(turn, revision) {
  if (unfinished(turn)) throw Error("原对话还有未结束的回复，请稍后刷新");
  if ((turn?.id || "") !== revision) throw Error("原对话已更新，请刷新后重试");
}
async function checkLatest(id, revision) {
  const latest = await rpc("thread/turns/list", {
    threadId: id,
    limit: 1,
    sortDirection: "desc",
    itemsView: "notLoaded",
  });
  checkRevision(latest.data[0], revision);
}
const sentToDesktop = new Set();
const queueErrors = new Map();
async function desktopQueue(id) {
  const { data } = await rpc("thread/queue/list", { threadId: id, limit: 50 });
  if (data.length) queued.add(id);
  else queued.delete(id);
  return data.map((q) => ({
    key: q.id,
    text: displayInput(q.input),
    removable: sentToDesktop.has(q.id),
  }));
}
async function enqueueDesktop(id, input, front = false) {
  const { queuedSubmission: q } = await rpc("thread/queue/add", {
    threadId: id,
    clientUserMessageId: randomUUID(),
    input,
  });
  sentToDesktop.add(q.id);
  queued.add(id);
  if (front) {
    try { await moveFirst(rpc, id, q.id); }
    catch { notify(id); return {id,queued:true,desktop:true,notice:"已提交，未确认置顶。请核对队列，勿重复发送。"}; }
  }
  notify(id);
  return { id, queued: true, desktop: true };
}
async function begin(key, job, entry) {
  job.effort = entry.effort;
  job.message = entry.text;
  job.followups = [];
  job.feed = new Map();
  job.startedAt = Math.floor(Date.now() / 1000);
  job.progress = "Mac 已收到 · 正在启动";
  job.partial = job.item = job.plan = job.files = undefined;
  const generation = ++job.generation;
  const r = await job.client.rpc("turn/start", {
    threadId: key,
    input: entry.input,
    effort: entry.effort,
    summary: config.model_reasoning_summary || "auto",
    model: settings.model,
    serviceTier: fastTier,
  });
  if (job.generation === generation && !job.advancing) job.turn = r.turn.id;
  notify(key);
}
async function advance(key, job, turnId) {
  if (job.advancing || (job.turn && job.turn !== turnId)) return;
  job.advancing = true;
  job.turn = null;
  for (const [token, a] of approvals)
    if (a.key === key) approvals.delete(token);
  if (!job.next.length) return finish(key);
  job.progress = "准备下一条…";
  notify(key);
  try {
    job.snapshot = await recent(key);
    const entry = job.next.shift();
    if (!entry) return finish(key);
    job.advancing = false;
    await begin(key, job, entry);
  } catch (e) {
    queueErrors.set(key, "队列启动失败，请核对记录后重发。" + e.message);
    if (active.get(key) === job) finish(key);
  }
}
async function resume(client, id, revision, input) {
  try {
    return await client.rpc("thread/resume", {
      threadId: id,
      excludeTurns: true,
      ...(owned.has(id) ? settings : { serviceTier: fastTier }),
    });
  } catch (e) {
    // A desktop session can keep its writer even while idle. Only that
    // conflict is eligible for handoff, never an ambiguous send failure.
    if (!e.message.includes("already has an active writer")) throw e;
    client.close();
    await checkLatest(id, revision);
    await enqueueDesktop(id, input);
    return null;
  }
}
async function recent(id, cursor = null) {
  const page = await rpc("thread/turns/list", {
    threadId: id, cursor, limit: cursor ? 20 : 5, sortDirection: "desc",
    itemsView: "summary",
  });
  const turns = page.data.reverse();
  Object.defineProperty(turns,"historyCursor",{value:page.nextCursor || null});
  return turns;
}
async function mobileTurns(id, turns) {
  const latest = turns.at(-1);
  const messages = [];
  let insertAt = 0;
  for (const turn of turns) {
    const startIndex = messages.length;
    for (const item of turn.items) {
      if (item.type === "userMessage")
        messages.push({
          user: true,
          text: displayInput(item.content),
        });
      if (turn === latest && item.type === "userMessage")
        insertAt = messages.length;
      if (item.type === "agentMessage" && item.phase !== "commentary")
        messages.push({ text: item.text, id: item.id });
    }
    if (!unfinished(turn)) {
      const reply=messages.slice(startIndex).findLast(m=>!m.user);
      const files=await outputs(id,turn,messages.slice(startIndex).filter(m=>!m.user).map(m=>m.text).join("\n")).catch(()=>[]);
      if(files.length) {
        if(reply) reply.files=files;
        else messages.push({text:"已修改文件",files});
      }
    }
    if (turn.error) messages.push({ text: turn.error.message });
    for (let i=startIndex; i<messages.length; i++) messages[i].turnId = turn.id;
  }
  for (const m of messages)
    if (m.user && m.text.startsWith(prefix))
      m.text = m.text.split(separator).at(-1);
  return {messages, insertAt, turnIds:turns.map(t => t.id), historyCursor:turns.historyCursor || null};
}
function goalDigest(turns,activity,partial){
  const user=[], replies=[], notes=[];
  function clean(s){
    return (s||"").split(separator).at(-1).replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g," ").replace(/\[([^\]]+)\]\([^)]+\)/g,"$1").replace(/\[Pocket 附件\].*/g,"").replace(/[*#`]+/g,"").replace(/\s+/g," ").trim();
  }
  function clip(s,n){return s.length>n?s.slice(0,n)+"…":s}
  for(const t of turns)for(const x of t.items||[]){
    if(x.type==="userMessage"){
      const s=clean(displayInput(x.content));
      if(s&&!s.startsWith("【Pocket 暂停 Goal")&&!s.startsWith("<"))user.push(s);
    }
    if(x.type==="agentMessage"&&x.text)(x.phase==="commentary"?notes:replies).push(clean(x.text));
  }
  if(partial)notes.push(clean(partial));
  else if(activity.some(x=>x.kind==="note")) notes.push(clean(activity.filter(x=>x.kind==="note").at(-1).text));
  const result=[],seen=new Set();
  function add(label,s,n=145){
    if(!s||seen.has(s))return;
    seen.add(s);result.push({label,text:clip(s,n)});
  }
  add("最近要求",user.at(-1),95);
  const last=replies.filter(Boolean).at(-1);
  const sentences=(last||"").split(/(?<=[。！？])\s*/);
  const important=sentences.find(s=>/完成|结果|验证|发现|确认|已将|修复|测试|结论|通过/.test(s));
  add("最近回复",important||last);
  const progress=notes.filter(Boolean).at(-1);
  if(unfinished(turns.at(-1))||!last)add("最新进展",progress);
  const todo=sentences.findLast(s=>/尚未|还需|仍需|未解决|下一步|接下来|仍然|阻塞|还差|等待|待验证/.test(s));
  if(todo!==important)add("回复中提到的待办",todo);
  if(!last&&!progress)add("最近操作",activity.filter(x=>x.kind==="operation").at(-1)?.text);
  return result;
}

const pauseLocks = new Set();
const goalKey = g => g && createHash("sha256").update(JSON.stringify([g.createdAt,g.objective])).digest("hex");
const pauseText = g => "【Pocket 暂停 Goal · "+goalKey(g).slice(0,12)+"】用户请求暂停本会话当前 Goal（创建时间 "+g.createdAt+"，目标开头："+JSON.stringify(g.objective.slice(0,80))+"）。如果目标已更换或不再活跃，不作修改。请立即用可用的 Goal 管理功能将其设为 paused，保留目标和进度，停止继续执行该计划。不要标记完成、删除目标或终止其他任务。核实状态后简短回复；若无法暂停，请明确说明。";
async function queuedGoal(id) {return getGoal(rpc,id)}
async function pauseFirst(id,key) {
  if(pauseLocks.has(id)) throw Error("正在提交，请稍后刷新");
  pauseLocks.add(id);
  try {
    const goal=await queuedGoal(id);
    if(!goal || goal.status!=="active" || goal.key!==key) throw Error("Goal 已变化，请刷新后确认");
    if(active.has(id)) throw Error("本轮由 Pocket 执行，请先停止本轮再操作");
    const text=pauseText(goal);
    const list=async()=>rpc("thread/queue/list",{threadId:id,limit:50});
    let page=await list();
    if(page.nextCursor || page.data.length>=50) throw Error("队列过长，请先整理待发消息");
    let q=page.data.find(x=>displayInput(x.input)===text);
    if(!q){
      const fresh=await queuedGoal(id);
      if(fresh?.status!=="active" || fresh.key!==key)throw Error("Goal 已变化，请刷新");
      q=(await rpc("thread/queue/add",{threadId:id,clientUserMessageId:randomUUID(),input:[{type:"text",text}]})).queuedSubmission;
      sentToDesktop.add(q.id);
    }
    for(let i=0;i<3;i++){
      page=await list();
      if(!page.data.some(x=>x.id===q.id))return {result:"已离开队列，等待确认 Goal 状态"};
      queued.add(id);
      if(page.data[0].id===q.id)return {result:"已置顶，等待桌面端处理"};
      if(page.nextCursor)break;
      try{await rpc("thread/queue/reorder",{threadId:id,queuedSubmissionIds:[q.id,...page.data.filter(x=>x.id!==q.id).map(x=>x.id)]})}catch{continue}
    }
    return {result:(await list()).data[0]?.id===q.id?"已置顶，等待桌面端处理":"暂未确认置顶，请刷新查看队列"};
  } finally {pauseLocks.delete(id);notify(id)}
}

const stopNote = turn => "【Pocket 请求停止 · "+turn+"】请停止继续执行上一轮任务，简短回报进度并等待用户下一条指令。保留代码、数据、Goal 和其他任务，不要终止独立的后台进程。";
async function priority(id,revision,input,stop=false){
  if(pauseLocks.has(id))throw Error("正在调整队列，请稍后再试");
  pauseLocks.add(id);
  try{
    const list=()=>rpc("thread/queue/list",{threadId:id,limit:50});
    const before=await list();
    const latest=(await rpc("thread/turns/list",{threadId:id,limit:1,sortDirection:"desc",itemsView:"notLoaded"})).data[0];
    if(active.has(id)||!latest||latest.id!==revision||!(unfinished(latest)||(!stop&&before.data.length)))throw Error("原轮次已变化，请刷新后确认");
    const text=stopNote(revision);
    if(stop) input=[{type:"text",text}];
    let q=stop&&before.data.find(x=>displayInput(x.input)===text);
    if(!q){
      if(before.nextCursor||before.data.length>=50)throw Error("队列过长，请先整理待发消息");
      q=(await rpc("thread/queue/add",{threadId:id,clientUserMessageId:randomUUID(),input})).queuedSubmission;
      sentToDesktop.add(q.id);
    }
    queued.add(id);
    const result=notice=>({id,queued:true,desktop:true,notice});
    for(let i=0;i<3;i++){
      const page=await list().catch(()=>null);
      if(!page||page.nextCursor)break;
      if(!page.data.some(x=>x.id===q.id))return result("消息已离开队列，请核对桌面回复");
      if(page.data[0].id===q.id)return result(stop?"停止请求已置顶，等待桌面处理":"已插到队首，等待桌面处理");
      if(i<2)await rpc("thread/queue/reorder",{threadId:id,queuedSubmissionIds:[q.id,...page.data.filter(x=>x.id!==q.id).map(x=>x.id)]}).catch(()=>{});
    }
    return result("已提交，未确认置顶，请核对队列");
  }finally{pauseLocks.delete(id);notify(id)}
}

async function handle({
  action,
  id,
  cursor,
  token,
  decision, answers,
  message,
  revision,
  create,
  choice,
  attachments,
  mode,
  targetTurn,
  queueKey, operation, objective,
}) {
  if (action === "options")
    return { efforts, defaultEffort, model: config.model, fast: true };
  if (action === "list") {
    const r = await rpc("thread/list", {
      limit: 10,
      cursor: cursor || null,
      modelProviders: [],
      sortKey: "updated_at",
    });
    return {
      viewStream:true, cursor: r.nextCursor,
      rows: await Promise.all([...new Map(r.data.map((t) => [t.id, t])).values()].map(async (t) => {
        const goalStatus=(await getGoal(rpc,t.id).catch(()=>null))?.status;
        return {
          id: t.id,
          title: remember(t),
          project: basename(t.cwd),
          time: t.updatedAt,
          mobile: owned.has(t.id),
          goalStatus, busy: goalStatus==="active" || active.has(t.id) || queued.has(t.id),
          waiting: [...approvals.values()].some((a) => a.key === t.id),
        };
      })),
      model: config.model,
      fast: true,
    };
  }
  if (action === "read" && !known.has(id) && /^[a-f0-9-]{36}$/.test(id)) {
    const { thread } = await rpc("thread/read", { threadId: id });
    if (thread.id !== id) throw Error("无法找到原对话");
    remember(thread);
  }
  const creating = action === "send" && id === "" && create === true;
  if (!creating && (!id || (!known.has(id) && !owned.has(id))))
    throw Error("请从列表打开原对话，或点击新建对话");
  if(action==="pauseFirst")return pauseFirst(id,token);
  if(action==="requestStop")return priority(id,revision,null,true);
  if (action === "history") {
    if (typeof cursor !== "string" || !cursor || cursor.length > 4096)
      throw Error("缺少有效的历史记录位置，请重新打开会话");
    return mobileTurns(id, await recent(id,cursor));
  }
  if (action === "goal" || action === "promote") {
    if (locks.has(id)) throw Error("会话正在更新，请稍后重试");
    locks.add(id);
    try {
      const job = active.get(id);
      if (action === "goal") {
        const call = job ? job.client.rpc.bind(job.client) : rpc;
        return await changeGoal(call, id, token, operation, objective);
      }
      if (!job) return await moveFirst(rpc, id, queueKey);
      const i = job.next.findIndex(q => q.key === queueKey);
      if (i < 0) throw Error("待发消息已变化，请刷新");
      job.next.unshift(job.next.splice(i,1)[0]);
      return {first:true};
    } catch(e) {
      if (e.message.includes("active writer")) throw Error("桌面端正独占此会话，请在桌面修改 Goal");
      throw e;
    } finally { locks.delete(id); notify(id); }
  }
  if (action === "effort") {
    if (locks.has(id)) throw Error("消息正在发送，请稍后再试");
    saveEffort(id, choice);
    return { choice };
  }
  if (action === "peek") {
    if (active.has(id) || queued.has(id)) return { changed: true };
    const latest = await rpc("thread/turns/list", {
      threadId: id,
      limit: 1,
      sortDirection: "desc",
      itemsView: "notLoaded",
    });
    return {
      changed:
        (latest.data[0]?.id || "") !== revision || unfinished(latest.data[0]),
    };
  }
  if (action === "read") {
    const current = active.get(id);
    const goalRead = getGoal(current ? current.client.rpc.bind(current.client) : rpc, id)
      .catch(() => undefined);
    const [desktopPending, turns, effort] = current
      ? [[], current.snapshot, current.effort]
      : await Promise.all([desktopQueue(id), recent(id), threadEffort(id)]);
    const waiting = desktopPending.length > 0;
    const t = { turns };
    const latest = turns.at(-1);
    const feed = current?.feed || (await savedFeed(id, latest));
    const {messages, insertAt:position, turnIds, historyCursor} = await mobileTurns(id,turns);
    let insertAt = position;
    const job = active.get(id);
    const external = !job && unfinished(t.turns.at(-1));
    const pending = job
      ? job.next.map((e) => ({ key: e.key, text: e.text, removable: true }))
      : desktopPending;
    if (job) {
      messages.push({ user: true, text: job.message });
      for (const text of job.followups) messages.push({ user: true, text });
    }
    if (job) insertAt = messages.length;
    if (job?.partial) {
      const existing = messages.find((m) => m.id === job.item);
      if (existing) existing.text = job.partial;
      else messages.push({ text: job.partial });
    }
    return {
      viewStream:true, messages, turnIds, historyCursor,
      activity:
        waiting && !job && !external ? [] : displayFeed(job?.feed || feed),
      insertAt,
      activityId: job?.turn || latest?.id,
      startedAt: job?.startedAt || latest?.startedAt,
      durationMs: job ? null : latest?.durationMs,
      title: known.get(id),
      efforts,
      defaultEffort,
      choice: preferences.get(id) || "",
      currentEffort: job?.effort || effort || null,
      goal: await goalRead.then(g=>g && ({...g,summary:g.objective.slice(0,100),digest:goalDigest(t.turns,displayFeed(job?.feed||feed),job?.partial),position:desktopPending.findIndex(x=>x.text===pauseText(g))+1})),
      desktopControl: !job && (external||waiting),
      desktopRunning: external,
      stopRequested: external && desktopPending.some(x=>x.text===stopNote(latest.id)),
      controls: true,
      model: config.model,
      fast: !external && !waiting,
      desktop: !!(external || waiting),
      revision: t.turns.at(-1)?.id || "",
      mobile: owned.has(id),
      busy: !!job || !!waiting || external,
      canStop: !!job?.turn,
      canSteer: !!job?.turn || external,
      targetTurn: job?.turn || (external ? latest.id : null),
      questions:[...(job?.feed || feed).values()].filter(q=>q.kind==="question" && !pending.some(v=>q.questions.every(x=>v.text.includes(x.title)))) ,
      pending,
      queueError: queueErrors.get(id),
      progress: external
        ? "桌面端处理中"
        : waiting
          ? "已排队，等待桌面端接收…"
          : job?.progress,
      plan: job?.plan,
      requests: [...approvals.values()]
        .filter((a) => a.key === id)
        .map(({ token, detail, questions }) => ({ token, detail, questions })),
    };
  }
  if(action==="answer"){
    const a=approvals.get(token),job=active.get(id);
    if(!a?.questions || a.key!==id || !job || a.turn!==job.turn) throw Error("问题已失效，请刷新");
    if(!Array.isArray(answers)||answers.length!==a.questions.length) throw Error("请回答全部问题");
    const entries=a.questions.map((q,i)=>{
      const v=answers[i];
      if(typeof v!=="string" || !v.trim() || v.length>4000 ||
        (q.options?.length && !q.isOther && !q.options.some(o=>o.label===v))) throw Error("请检查第 "+(i+1)+" 个回答");
      return [q.id,{answers:[v]}];
    });
    job.client.write({id:a.id,result:{answers:Object.fromEntries(entries)}});
    approvals.delete(token);
    notify(id);
    return {answered:true};
  }
  if (action === "approve") {
    const a = approvals.get(token);
    if (a?.questions || a?.key !== id || !["accept", "decline"].includes(decision))
      throw Error("审批已失效");
    approvals.delete(token);
    active.get(id).client.write({ id: a.id, result: { decision } });
    notify(id);
    return {};
  }
  if (action === "cancelQueued") {
    const job = active.get(id);
    const index = job?.next.findIndex((e) => e.key === queueKey) ?? -1;
    if (index >= 0) job.next.splice(index, 1);
    else if (sentToDesktop.has(queueKey)) {
      await rpc("thread/queue/delete", {
        threadId: id,
        queuedSubmissionId: queueKey,
      });
      sentToDesktop.delete(queueKey);
    } else throw Error("该消息已经开始或无法撤回");
    notify(id);
    return {};
  }
  if (action === "stop") {
    const job = active.get(id);
    if (!job?.turn || targetTurn !== job.turn)
      throw Error("当前回复已结束，请刷新");
    return job.client.rpc("turn/interrupt", {
      threadId: id,
      turnId: targetTurn,
    });
  }
  if (
    action !== "send" ||
    typeof message !== "string" ||
    message.length > 12000 ||
    locks.has(id)
  )
    throw Error("请检查消息或稍后重试");
  locks.add(id);
  let client;
  try {
    const selected = creating ? (choice ?? "") : preferences.get(id) || "";
    if (choice !== undefined && choice !== selected)
      throw Error("思考强度已在另一页面修改，请刷新后重试");
    if (selected !== "" && !efforts.includes(selected))
      throw Error("当前模型不支持该思考强度，请重新选择");
    const input = await makeInput(message.trim(), attachments);
    const text = displayInput(input);
    const running = active.get(id);
    queueErrors.delete(id);
    if (mode === "steer") {
      if (!running && !creating && targetTurn && revision===targetTurn) {
        const latest=(await recent(id)).at(-1);
        if(latest?.id!==targetTurn || !unfinished(latest)) throw Error("当前轮已变化，草稿已保留");
        try {
          await rpc("turn/steer",{threadId:id,expectedTurnId:targetTurn,input,clientUserMessageId:randomUUID()});
        } catch(e) {
          if(/not found|not loaded|active writer|no active turn|not initialized|not running|no rollout|not steerable/i.test(e.message))
            throw Error("桌面端无法接收本轮插话，草稿已保留。可点「插队」优先下一轮。");
          throw e;
        }
        notify(id);
        return {id,steered:true};
      }
      if (!running?.turn || targetTurn !== running.turn)
        throw Error("原回复已结束，草稿已保留");
      await running.client.rpc("turn/steer", {
        threadId: id,
        expectedTurnId: targetTurn,
        input,
        clientUserMessageId: randomUUID(),
      });
      if(running.turn===targetTurn) {
        running.followups.push(text);
        for(const [k,q] of running.feed) if(q.kind==="question" && q.questions.every(v=>text.includes(v.title))) running.feed.delete(k);
      }
      notify(id);
      return { id, steered: true };
    }
    if (running) {
      if (mode === "front" && (!targetTurn || targetTurn !== running.turn))
        throw Error("当前轮次已变化，草稿已保留");
      if (mode !== "queue" && mode !== "front") throw Error("会话已开始，请刷新后排队发送");
      running.next[mode === "front" ? "unshift" : "push"]({
        key: randomUUID(),
        input,
        text,
        effort: selected || running.effort,
      });
      notify(id);
      return { id, queued: true };
    }
    if (creating && mode === "front") throw Error("新会话没有待发队列");
    const snapshot = creating ? [] : await recent(id);
    if (mode === "front") {
      if ((snapshot.at(-1)?.id || "") !== revision ||
          (!unfinished(snapshot.at(-1)) && !(await desktopQueue(id)).length))
        throw Error("原队列已变化，草稿已保留");
      return await enqueueDesktop(id, input, true);
    }
    if (!creating) {
      if (
        mode === "queue" &&
        (unfinished(snapshot.at(-1)) || (await desktopQueue(id)).length)
      )
        return await enqueueDesktop(id, input);
      if (mode === "queue" && targetTurn && snapshot.at(-1)?.id === targetTurn)
        revision = targetTurn;
      checkRevision(snapshot.at(-1), revision);
    }
    const inherited = !creating && !selected ? await threadEffort(id) : null;
    client = await connect();
    const t = creating
      ? await client.rpc("thread/start", {
          ...settings,
          cwd,
        })
      : await resume(client, id, revision, input);
    if (!t) return { id, queued: true, desktop: true };
    const key = t.thread.id;
    if (creating) {
      appendFileSync("mobile.ids", key + "\n", { mode: 0o600 });
      owned.add(key);
      projects.set(key,t.thread.cwd);
      known.set(key, text.slice(0, 70));
      if (selected) saveEffort(key, selected);
    } else {
      if (key !== id) throw Error("未能续接原对话，已取消发送");
      await checkLatest(id, revision);
    }
    const job = { client, snapshot, next: [], generation: 0 };
    active.set(key, job);
    try {
      await begin(key, job, {
        text,
        input,
        effort: selected || inherited || defaultEffort,
      });
    } catch (e) {
      if (active.get(key) === job) finish(key);
      throw e;
    }
    return { id: key };
  } catch (e) {
    client?.close();
    throw e;
  } finally {
    locks.delete(id);
  }
}
import { assets, sendRead } from "./delivery.mjs";
const files = {
  "/": ["text/html", "index.html"],
  "/app.js": ["text/javascript", "app.js"],
  "/style.css": ["text/css", "style.css"],
  "/icons.js": ["text/javascript", "icons.js"],
  "/icon.png": ["image/png", "icon.png"],
};
const routes = assets(files,links);
http
  .createServer(async (req, res) => {
    const peer = req.socket.remoteAddress;
    res.setHeader("Cache-Control", "no-store");
    if(req.method==="GET" && /^\/download\/[a-f0-9-]{36}$/.test(req.url)) {
      if(![phone,address].includes(peer) || req.headers.host!==host ||
        (req.headers.origin && !["http://"+host].includes(req.headers.origin))) return res.writeHead(403).end();
      res.setHeader("X-Content-Type-Options","nosniff");
      return downloadFile(req,res);
    }
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; connect-src 'self' " + links.windows + "; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    const fromUI=secondaryUI(req,res);
    if(fromUI && req.method==="OPTIONS")return res.writeHead(204).end();
    if (!fromUI && (
      ![phone, address].includes(peer) ||
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== "http://" + host) ||
      (req.headers["sec-fetch-site"] === "cross-site" && !shellNavigation(req))
    ))
      return res.writeHead(403).end();
    if (req.method === "GET" && routes.has(req.url))
      return routes.get(req.url)(req, res);
    const watch = /^\/events\/([a-f0-9-]{36})$/.exec(req.url)?.[1];
    if (req.method === "GET" && (req.url === "/events" || watch)) {
      if (watch) {
        res.watch = watch;
        res.update = subscribe(res, watch, id => handle({action:"read", id}));
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(": ready\n\n");
      clients.add(res);
      const timer = setInterval(() => res.write(": ping\n\n"), 15000);
      res.on("close", () => {
        clearInterval(timer);
        clients.delete(res);
      });
      return;
    }
    if (
      req.method !== "POST" ||
      !["/api", "/upload"].includes(req.url) ||
      req.headers["x-pocket"] !== "1" ||
      (!fromUI && req.headers.origin !== "http://" + host)
    )
      return res.writeHead(403).end();
    res.setHeader("Content-Type", "application/json");
    try {
      if (req.url === "/upload")
        return res.end(JSON.stringify(await upload(req)));
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 64000) throw Error("消息过长");
      }
      const data = JSON.parse(body);
      if (
        data.action === "receipt" ||
        (data.action === "send" && data.ticket)
      ) {
        const ticket = data.ticket;
        if (!/^[a-f0-9]{32}$/.test(ticket)) throw Error("无效回执");
        if (data.action === "send" && !receipts.has(ticket)) {
          const entry = { pending: true };
          receipts.set(ticket, entry);
          handle(data).then(
            (result) => Object.assign(entry, result, { pending: false }),
            (err) =>
              Object.assign(entry, { pending: false, error: err.message }),
          );
          setTimeout(() => receipts.delete(ticket), 86400000).unref();
        }
        res.end(
          JSON.stringify(
            receipts.get(ticket) || { error: "回执已过期，请核对手机会话" },
          ),
        );
      } else if (data.action === "list" || data.action === "read" || data.action === "history") {
        sendRead(req, res, await handle(data));
      } else res.end(JSON.stringify(await handle(data)));
    } catch (e) {
      res.end(JSON.stringify({ error: e.message.slice(0, 450) }));
    }
  })
  .listen(port, address);
