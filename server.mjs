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
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
process.chdir(import.meta.dirname);
import { readConfig } from "./config.mjs";
const { address, phone, port, cwd, cli: executable, usage } = readConfig();
const host = address + ":" + port;
const approvals = new Map(),
  active = new Map(),
  known = new Map();
const owned = new Set(
  existsSync("mobile.ids")
    ? readFileSync("mobile.ids", "utf8").trim().split("\n")
    : [],
);
const clients = new Set();
function notify(id) {
  for (const c of clients) c.write("data: " + id + "\n\n");
}
// Keep the history reader independent. A loaded thread in a long-lived writer
// would miss turns appended by the desktop between two phone messages.
async function connect(reader = false) {
  const cli = spawn(
    executable,
    ["app-server"],
    { stdio: ["pipe", "pipe", "ignore"], cwd: process.env.HOME },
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
  cli.on("error", () => {
    console.error("无法启动 Codex，请检查 POCKET_CODEX 和执行权限");
    client.close();
  });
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
      capabilities: { experimentalApi: reader },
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
  if (id != null) {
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
const model = models.find((m) => m.model === config.model) || models.find((m) => m.isDefault);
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
async function enqueueDesktop(id, input) {
  const { queuedSubmission: q } = await rpc("thread/queue/add", {
    threadId: id,
    clientUserMessageId: randomUUID(),
    input,
  });
  sentToDesktop.add(q.id);
  queued.add(id);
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
async function recent(id) {
  const page = await rpc("thread/turns/list", {
    threadId: id,
    limit: 5,
    sortDirection: "desc",
  });
  return page.data.reverse();
}
async function handle({
  action,
  id,
  cursor,
  token,
  decision,
  message,
  revision,
  create,
  choice,
  attachments,
  mode,
  targetTurn,
  queueKey,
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
      cursor: r.nextCursor,
      rows: [...new Map(r.data.map((t) => [t.id, t])).values()].map((t) => {
        return {
          id: t.id,
          title: remember(t),
          project: basename(t.cwd),
          time: t.updatedAt,
          mobile: owned.has(t.id),
          busy: active.has(t.id) || queued.has(t.id),
          waiting: [...approvals.values()].some((a) => a.key === t.id),
        };
      }),
      model: config.model,
      fast: true,
      usage,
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
    const desktopPending = current ? [] : await desktopQueue(id);
    const waiting = desktopPending.length > 0;
    const t = { turns: current?.snapshot || (await recent(id)) };
    const latest = t.turns.at(-1);
    const feed = current?.feed || (await savedFeed(id, latest));
    const messages = [];
    let insertAt = 0;
    for (const turn of t.turns) {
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
      if (turn.error) messages.push({ text: turn.error.message });
    }
    for (const m of messages)
      if (m.user && m.text.startsWith(prefix))
        m.text = m.text.split(separator).at(-1);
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
      messages,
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
      currentEffort: job?.effort || (await threadEffort(id)),
      model: config.model,
      fast: !external && !waiting,
      desktop: !!(external || waiting),
      revision: t.turns.at(-1)?.id || "",
      mobile: owned.has(id),
      busy: !!job || !!waiting || external,
      canStop: !!job?.turn,
      targetTurn: job?.turn || null,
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
        .map(({ token, detail }) => ({ token, detail })),
    };
  }
  if (action === "approve") {
    const a = approvals.get(token);
    if (a?.key !== id || !["accept", "decline"].includes(decision))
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
      if (!running?.turn || targetTurn !== running.turn)
        throw Error("原回复已结束，草稿已保留");
      await running.client.rpc("turn/steer", {
        threadId: id,
        expectedTurnId: targetTurn,
        input,
        clientUserMessageId: randomUUID(),
      });
      running.followups.push(text);
      notify(id);
      return { id, steered: true };
    }
    if (running) {
      if (mode !== "queue") throw Error("会话已开始，请刷新后排队发送");
      running.next.push({
        key: randomUUID(),
        input,
        text,
        effort: selected || running.effort,
      });
      notify(id);
      return { id, queued: true };
    }
    const snapshot = creating ? [] : await recent(id);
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
const files = {
  "/": ["text/html", "index.html"],
  "/app.js": ["text/javascript", "app.js"],
  "/style.css": ["text/css", "style.css"],
  "/icons.js": ["text/javascript", "icons.js"],
  "/icon.png": ["image/png", "icon.png"],
};
http
  .createServer(async (req, res) => {
    const peer = req.socket.remoteAddress;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (
      ![phone, address].includes(peer) ||
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== "http://" + host) ||
      req.headers["sec-fetch-site"] === "cross-site"
    )
      return res.writeHead(403).end();
    if (req.method === "GET" && Object.hasOwn(files, req.url)) {
      const [mime, file] = files[req.url];
      return res
        .writeHead(200, { "Content-Type": mime })
        .end(readFileSync(file));
    }
    if (req.method === "GET" && req.url === "/events") {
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
      req.headers.origin !== "http://" + host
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
      } else res.end(JSON.stringify(await handle(data)));
    } catch (e) {
      res.end(JSON.stringify({ error: e.message.slice(0, 450) }));
    }
  })
  .listen(port, address, () => console.log("PocketCodex ready on http://" + host));
