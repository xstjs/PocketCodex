const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map((e) => [e.id, e]),
);
let rows = [],
  cursor,
  id = null,
  filter = 0,
  revision,
  reading = false,
  dirty = false,
  busy = false,
  sending = false;
const drafts = new Map(),
  filesByChat = new Map();
let targetTurn = null;
function selectedFiles() {
  return filesByChat.get(id) || [];
}
function removeButton(title, action) {
  const b = el("button", "");
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  const x = el("i", "");
  x.dataset.lucide = "x";
  b.append(x);
  b.onclick = action;
  return b;
}
function showFiles() {
  ui.attached.replaceChildren();
  const selected = selectedFiles();
  ui.attached.hidden = !selected.length;
  selected.forEach((f, i) => {
    const row = el("div", "");
    if (f.url) {
      const img = el("img", "");
      img.src = f.url;
      img.alt = "";
      row.append(img);
    }
    row.append(
      el("span", f.name),
      removeButton("移除 " + f.name, () => {
        if (sending) return;
        if (f.url) URL.revokeObjectURL(f.url);
        selected.splice(i, 1);
        showFiles();
      }),
    );
    ui.attached.append(row);
  });
  icons();
}
function addFiles(files) {
  if (sending) return;
  const selected = selectedFiles();
  if (
    files.length + selected.length > 6 ||
    files.some((f) => f.size === 0 || f.size > 25 * 1024 * 1024)
  ) {
    ui.error.textContent = "每条最多 6 个非空附件，每个最多 25 MB";
    return;
  }
  for (const file of files)
    selected.push({
      file,
      name: file.name,
      url: /^image\/(png|jpeg|webp|gif)$/.test(file.type)
        ? URL.createObjectURL(file)
        : null,
    });
  filesByChat.set(id, selected);
  showFiles();
}
ui.attach.onclick = () => ui.picker.click();
ui.picker.onchange = () => {
  addFiles([...ui.picker.files]);
  ui.picker.value = "";
};
ui.input.onpaste = (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) {
    e.preventDefault();
    addFiles(files);
  }
};
async function uploadFiles() {
  const files = selectedFiles();
  for (const [index, f] of files.entries()) {
    if (f.token) continue;
    ui.progress.textContent = "正在上传 " + (index + 1) + " / " + files.length;
    const res = await fetch("/upload", {
      method: "POST",
      headers: { "X-Pocket": "1", "X-File-Name": encodeURIComponent(f.name) },
      body: f.file,
      signal: AbortSignal.timeout(120000),
    });
    if (!res.ok) throw Error("附件上传失败");
    const result = await res.json();
    if (!result.token) throw Error(result.error || "附件上传失败");
    f.token = result.token;
  }
  return files.map(({ token, name }) => ({ token, name }));
}
function showQueue(r) {
  targetTurn = r.targetTurn;
  ui.steer.hidden = !r.canStop;
  ui.send.hidden = false;
  if (ui.send.dataset.busy !== String(r.busy)) {
    ui.send.dataset.busy = String(r.busy);
    ui.send.textContent = r.busy ? "排队" : "";
    if (!r.busy) {
      const icon = el("i", "");
      icon.dataset.lucide = "arrow-up";
      ui.send.append(icon);
    }
    ui.send.title = r.busy ? "排队发送" : "发送";
    ui.send.setAttribute("aria-label", ui.send.title);
  }
  ui.outbox.replaceChildren();
  ui.outbox.hidden = !r.pending?.length;
  for (const [i, q] of (r.pending || []).entries()) {
    const row = el("div", "");
    row.append(el("span", "待发 " + (i + 1) + " · " + q.text));
    if (q.removable)
      row.append(
        removeButton("撤回排队消息", async () => {
          if (await api("cancelQueued", { queueKey: q.key })) read();
        }),
      );
    ui.outbox.append(row);
  }
  ui.queueNotice.textContent =
    r.queueError || (r.desktop ? "本轮由桌面处理，沿用桌面思考强度和速度" : "");
  ui.queueNotice.hidden = !ui.queueNotice.textContent;
  icons();
}
const effortNames = {
  none: "关闭",
  minimal: "极轻",
  low: "轻度",
  medium: "中等",
  high: "高",
  xhigh: "超高",
  max: "最高",
  ultra: "最高＋自动委派",
  persistent: "持续工作",
};
const effortName = (value) => effortNames[value] || value || "未指定";
let saving = false,
  effortVersion = 0,
  lastChoice = "";
function showEffort(r) {
  const labels = id ? "跟随会话" : "使用默认";
  const names = r.efforts || [];
  const tag = labels + names.join(",");
  if (ui.effort.dataset.options !== tag) {
    ui.effort.replaceChildren(
      new Option(labels, ""),
      ...names.map((value) => new Option(effortName(value), value)),
    );
    ui.effort.dataset.options = tag;
  }
  ui.effortBar.hidden = !names.length;
  ui.effort.value = lastChoice = r.choice || "";
  ui.effort.disabled = sending;
  ui.effortStatus.textContent =
    (r.currentEffort ? (r.busy ? "当前" : "最近") : "默认") +
    " · " +
    effortName(r.currentEffort || r.defaultEffort);
}
ui.effort.onchange = async () => {
  if (!id || saving || sending) return;
  const choice = ui.effort.value;
  ui.effortStatus.textContent = "保存中…";
  saving = ui.effort.disabled = ui.send.disabled = true;
  effortVersion++;
  const result = await api("effort", { choice });
  if (result) lastChoice = result.choice;
  ui.effort.value = lastChoice;
  saving = ui.effort.disabled = false;
  ui.send.disabled = revision === undefined;
  ui.effortStatus.textContent = result ? "下条生效" : "保存失败";
  const version = ++effortVersion;
  setTimeout(() => {
    if (effortVersion === version && ui.effortStatus.textContent === "下条生效")
      read();
  }, 1500);
};
function rememberChat(key) {
  if (key) {
    sessionStorage.setItem("last", key);
    localStorage.setItem("last", key);
  } else {
    sessionStorage.removeItem("last");
    localStorage.removeItem("last");
  }
}
function el(tag, text, cls = "") {
  const e = document.createElement(tag);
  e.textContent = text;
  e.className = cls;
  return e;
}
async function api(action, data = {}) {
  try {
    const r = await fetch("/api", {
      signal: AbortSignal.timeout(14000),
      method: "POST",
      headers: { "X-Pocket": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ action, id, ...data }),
    });
    if (!r.ok) throw Error("连接失败，请检查 Tailscale");
    const result = await r.json();
    if (result.error) throw Error(result.error);
    ui.error.textContent = "";
    return result;
  } catch (e) {
    ui.error.textContent = e.message;
    return null;
  }
}
async function list(more = false) {
  const r = await api("list", { cursor: more ? cursor : null });
  if (!r) return;
  ui.model.textContent = r.model + (r.fast ? " · Fast" : "");
  ui.usage.hidden = !r.usage;
  if (r.usage) ui.usage.href = r.usage;
  rows = [
    ...new Map(
      (more ? rows.concat(r.rows) : r.rows).map((t) => [t.id, t]),
    ).values(),
  ];
  cursor = r.cursor;
  render();
}
function render() {
  ui.rows.replaceChildren();
  for (const t of rows) {
    if (
      (filter === 1 && !t.mobile) ||
      (filter === 2 && !t.busy) ||
      !(t.title + t.project)
        .toLowerCase()
        .includes(ui.search.value.toLowerCase())
    )
      continue;
    const row = el("button", "", "row");
    const icon = el("i", "");
    icon.dataset.lucide = t.mobile ? "smartphone" : "monitor";
    const info = el("div", "");
    info.append(
      el("b", t.title),
      el(
        "small",
        t.project + (t.waiting ? " · 等待审批" : t.busy ? " · 运行中" : ""),
      ),
    );
    row.append(
      icon,
      info,
      el(
        "time",
        new Date(t.time * 1000).toLocaleDateString("zh-CN", {
          month: "numeric",
          day: "numeric",
        }),
      ),
    );
    row.onclick = () => openChat(t.id, t.title);
    ui.rows.append(row);
  }
  if (!ui.rows.childElementCount) ui.rows.textContent = "暂无匹配会话";
  ui.more.hidden = !cursor;
  icons();
}
function openChat(next, title) {
  if (sending || saving) return;
  const version = ++effortVersion;
  ui.effortBar.hidden = true;
  ui.effort.value = lastChoice = "";
  drafts.set(id, ui.input.value);
  id = next;
  showFiles();
  showQueue({ busy: false });
  busy = false;
  if (id !== "") rememberChat(id);
  revision = undefined;
  ui.title.textContent = title;
  ui.input.value = drafts.get(id) || "";
  ui.logo.hidden = ui.home.hidden = id !== null;
  ui.back.hidden = ui.chat.hidden = ui.foot.hidden = id === null;
  ui.chat.replaceChildren();
  ui.approval.replaceChildren();
  ui.progress.textContent = id ? "加载中…" : "新会话";
  ui.send.disabled = !!id;
  ui.send.hidden = false;
  ui.stop.hidden = true;
  if (id === null) list();
  else if (id) read();
  else {
    ui.input.focus();
    api("options").then((r) => {
      if (r && version === effortVersion && id === "" && !sending) {
        showEffort(r);
        ui.model.textContent = r.model + (r.fast ? " · Fast" : "");
      }
    });
  }
}
function activityPanel(result) {
  const lines = result.activity || [];
  if (!lines.length) return;
  const panel = el("details", "", "activity");
  const previous = ui.chat.querySelector(".activity");
  panel.dataset.turn = result.activityId;
  panel.dataset.live = String(result.busy);
  panel.open =
    previous?.dataset.turn === result.activityId &&
    previous.dataset.live === panel.dataset.live
      ? previous.open
      : result.busy;
  const title = lines.some((line) => line.kind === "summary")
    ? "思考摘要与进度"
    : "执行进度";
  const header = el("summary", title);
  if (!result.busy && result.durationMs > 0)
    header.append(el("time", Math.ceil(result.durationMs / 1000) + " 秒"));
  panel.append(header);
  for (const line of lines) {
    const text = line.text.replace(/^\*\*([^\n]+?)\*\*(?=\s|$)/, "$1");
    const row = el("div", "", line.kind);
    if (line.kind === "summary") row.append(el("small", "思考摘要"));
    row.append(
      document.createTextNode(text + (line.count ? " × " + line.count : "")),
    );
    panel.append(row);
  }
  return panel;
}
async function read() {
  if (!id) return;
  if (reading) {
    dirty = true;
    return;
  }
  reading = true;
  const version = effortVersion,
    key = id,
    r = await api("read");
  reading = false;
  if (dirty) {
    dirty = false;
    setTimeout(read, 180);
  }
  if (!r || key !== id || sending || saving || version !== effortVersion)
    return;
  showEffort(r);
  revision = r.revision;
  if (r.title) ui.title.textContent = r.title;
  ui.model.textContent =
    r.model +
    (r.desktop
      ? " · 桌面接管"
      : r.fast
        ? r.busy
          ? " · Fast"
          : " · 默认 Fast"
        : "");
  const box = ui.chat,
    follow = box.scrollHeight - box.scrollTop - box.clientHeight < 100;
  const nodes = r.messages.map((m) =>
    el("article", m.text, m.user ? "user" : "assistant"),
  );
  const panel = activityPanel(r);
  if (panel) nodes.splice(r.insertAt, 0, panel);
  box.replaceChildren(...nodes);
  ui.send.disabled = sending;
  busy = r.busy;
  showQueue(r);
  ui.stop.hidden = !r.canStop;
  ui.progress.textContent = r.busy
    ? [
        r.progress,
        ...(r.plan || []).map(
          (s) => (s.status === "completed" ? "✓ " : "· ") + s.step,
        ),
      ].join("\n")
    : "";
  ui.approval.replaceChildren();
  for (const a of r.requests) {
    const d = el("div", a.detail);
    for (const decision of ["decline", "accept"]) {
      const b = el("button", decision === "accept" ? "允许一次" : "拒绝");
      b.onclick = async () => {
        if (await api("approve", { token: a.token, decision })) read();
      };
      d.append(b);
    }
    ui.approval.append(d);
  }
  if (follow) box.scrollTop = box.scrollHeight;
}
document.querySelector("form").onsubmit = (e) => {
  e.preventDefault();
  submitMessage(busy ? "queue" : "send");
};
ui.steer.onclick = () => submitMessage("steer");
async function submitMessage(mode) {
  const message = ui.input.value.trim();
  if (
    (!message && !selectedFiles().length) ||
    sending ||
    saving ||
    ui.send.disabled
  )
    return;
  const turn = targetTurn;
  ui.input.readOnly = ui.steer.disabled = ui.attach.disabled = true;
  sending = ui.effort.disabled = ui.send.disabled = true;
  effortVersion++;
  ui.progress.textContent = "发送中…";
  const ticket = Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
  const choice = ui.effort.value;
  let files;
  try {
    files = await uploadFiles();
  } catch (e) {
    ui.input.readOnly =
      ui.steer.disabled =
      ui.attach.disabled =
      ui.effort.disabled =
      sending =
      ui.send.disabled =
        false;
    ui.progress.textContent = e.message;
    return;
  }
  sessionStorage.setItem(
    "pending",
    JSON.stringify({ ticket, id, message, choice, files }),
  );
  ui.progress.textContent = "发送中…";
  ui.input.readOnly = true;
  let r = await api("send", {
    message,
    mode,
    targetTurn: turn,
    attachments: files.map((f) => f.token),
    revision,
    ticket,
    create: id === "",
    choice,
  });
  if (!r) r = await api("receipt", { ticket });
  await checkReceipt(ticket, r, message);
}
async function checkReceipt(ticket, r, message) {
  for (let i = 0; r?.pending && i < 120; i++) {
    ui.progress.textContent = id
      ? "Mac 已收到 · 正在续接原对话"
      : "Mac 已收到 · 正在创建对话";
    await new Promise((resolve) => setTimeout(resolve, 500));
    r = await api("receipt", { ticket });
  }
  ui.steer.disabled = ui.attach.disabled = ui.input.readOnly = false;
  sending = ui.effort.disabled = false;
  if (!r || r.pending || !r.id || (id && r.id !== id)) {
    if (!r?.pending) sessionStorage.removeItem("pending");
    ui.send.disabled = !!id && revision === undefined;
    ui.progress.textContent = "发送未确认，请先核对对话记录";
    return;
  }
  ui.send.disabled = true;
  const display =
    message ||
    selectedFiles()
      .map((f) => "附件 · " + f.name)
      .join("\n");
  if (!id) ui.title.textContent = display.slice(0, 36);
  for (const f of selectedFiles()) if (f.url) URL.revokeObjectURL(f.url);
  filesByChat.delete(id);
  showFiles();
  sessionStorage.removeItem("pending");
  drafts.delete(id);
  id = r.id;
  rememberChat(id);
  ui.progress.textContent = r.queued
    ? "已排队"
    : r.steered
      ? "已补充到当前回复"
      : "Mac 已收到";
  ui.input.value = "";
  if (!r.queued) ui.chat.append(el("article", display, "user"));
  ui.chat.scrollTop = ui.chat.scrollHeight;
  read();
}
ui.stop.onclick = async () => {
  await api("stop", { targetTurn });
  read();
};
ui.back.onclick = () => openChat(null, "Codex Pocket");
ui.create.onclick = () => openChat("", "新会话");
ui.more.onclick = () => list(true);
ui.search.oninput = render;
document.querySelectorAll("nav button").forEach(
  (b, i) =>
    (b.onclick = () => {
      filter = i;
      document.querySelector(".chosen").classList.remove("chosen");
      b.classList.add("chosen");
      render();
    }),
);
const refresh = () => (id === null ? list() : read());
ui.reload.onclick = refresh;
let timer;
const events = new EventSource("/events");
events.onmessage = (e) => {
  if (!timer && (id === null || e.data === id))
    timer = setTimeout(
      () => {
        timer = null;
        refresh();
      },
      id ? 250 : 1600,
    );
};
events.onopen = refresh;
events.onerror = () => (ui.error.textContent = "连接中断，正在重连…");
document.onvisibilitychange = () => {
  if (!document.hidden) refresh();
};
icons();
const pending = sessionStorage.getItem("pending");
const last = sessionStorage.getItem("last") || localStorage.getItem("last");
if (pending) {
  const {
    ticket,
    id: target,
    message,
    files,
  } = pending.startsWith("{")
    ? JSON.parse(pending)
    : { ticket: pending, id: last, message: "" };
  openChat(target || "", "核对发送状态");
  ui.input.value = message;
  if (files?.length) {
    filesByChat.set(id, files);
    showFiles();
  }
  sending = ui.send.disabled = ui.input.readOnly = true;
  api("receipt", { ticket }).then((r) => checkReceipt(ticket, r, message));
} else if (last) openChat(last, "正在恢复对话");
else list();
let checking = false;
setInterval(async () => {
  if (document.hidden || !id || sending || reading || checking) return;
  if (busy) return read();
  if (!revision || ui.error.textContent) return;
  const key = id;
  checking = true;
  const r = await api("peek", { revision });
  checking = false;
  if (key === id && r?.changed && !sending) read();
}, 1800);
