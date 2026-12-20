const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map((e) => [e.id, e]),
);
const macOrigin = pocketLinks.mac;
const relayOrigin = pocketLinks.relay;
if (location.origin === macOrigin && location.hash === "#windows") {
  sessionStorage.setItem("device","windows");
  sessionStorage.setItem("backToRelay","1");
  history.replaceState(null,"","/");
}
if ([macOrigin,relayOrigin].includes(location.origin) && location.hash === "#mac") {
  sessionStorage.setItem("device","mac");
  history.replaceState(null,"","/");
}
// Recover tabs opened before the relay-origin switch was introduced.
if (location.origin === relayOrigin && sessionStorage.getItem("device") === "windows") {
  sessionStorage.setItem("device","mac");
  location.replace(macOrigin + "/#windows");
}
if(!pocketLinks.windows){ui.winDevice.hidden=true;sessionStorage.removeItem("device")}
const windowsMode = location.origin === pocketLinks.windows || sessionStorage.getItem("device") === "windows";
const endpoint = windowsMode ? pocketLinks.windows : "";
const nativeWindows = location.origin === pocketLinks.windows;
if(nativeWindows && !macOrigin)ui.macDevice.hidden=true;
let canStream = !windowsMode || nativeWindows;
const prefix = windowsMode ? "windows:" : "";
const device = windowsMode ? "Windows" : "Mac";
ui.model.textContent = "连接 " + device + " 中…";
for(const name of ["training","usage"]) if(pocketLinks[name]){const a=ui[name+"Link"];a.href=pocketLinks[name];a.hidden=false}
for (const [button,win] of [[ui.macDevice,false],[ui.winDevice,true]]) {
  button.setAttribute("aria-pressed", String(win === windowsMode));
  button.onclick = () => {
    if (win === windowsMode) return;
    if (saving || sending) return alert("请等当前提交完成后再切换");
    if ([...filesByChat.values()].some(files => files.length) &&
        !confirm("切换将清除尚未发送的附件，保留文字草稿。继续吗？")) return;
    if (id !== null) drafts.set(id,ui.input.value);
    sessionStorage.setItem(prefix+"drafts",JSON.stringify([...drafts].filter(([key,v])=>key!==null && v)));
    sessionStorage.setItem(prefix+"screen",JSON.stringify(id));
    if (!win && nativeWindows) {
      location.assign(macOrigin + "/#mac");
      return;
    }
    if (win && location.origin === relayOrigin) {
      sessionStorage.setItem("device","mac");
      location.assign(macOrigin + "/#windows");
      return;
    }
    if (!win && location.origin === macOrigin && sessionStorage.getItem("backToRelay")) {
      sessionStorage.removeItem("backToRelay");
      sessionStorage.setItem("device","mac");
      location.assign(relayOrigin + "/#mac");
      return;
    }
    sessionStorage.setItem("device",win?"windows":"mac");
    location.reload();
  };
}
let rows = [],
  cursor,
  id = null,
  filter = 0,
  revision,
  reading = false,
  dirty = false,
  busy = false,
  sending = false;
const drafts = new Map(JSON.parse(sessionStorage.getItem(prefix+"drafts") || "[]")),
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
    const res = await fetch(endpoint + "/upload", {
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
const controls = el("div","","pocket-controls");
const forever = el("button","∞ 持续");
const goalButton = el("button","Goal");
const stopRequest=el("button","请求停止");
stopRequest.hidden=true;
stopRequest.onclick=async()=>{
  if(sending||saving||controlPending||!confirm("将停止请求放到桌面队首，当前轮可能继续运行。确认提交？"))return;
  controlPending=true;
  try{const r=await api("requestStop",{revision});if(r?.notice)alert(r.notice)}
  finally{controlPending=false;read()}
};
const firstButton = el("button","插队");
const goalState = {active:"进行中",paused:"已暂停",blocked:"受阻",complete:"已完成",usageLimited:"用量受限",budgetLimited:"预算受限"};
let controlPending = false, goalView, previousEffort = "", inheritedEffort = "";
controls.hidden = true;
ui.effortBar.after(controls);
for (const button of [forever,goalButton,firstButton,stopRequest]) {
  button.type="button"; controls.append(button);
}
function drawControls(r) {
  controls.hidden = !r.efforts;
  if (!r.efforts) return;
  inheritedEffort = r.currentEffort || r.defaultEffort || "";
  forever.hidden = !r.efforts.includes("persistent");
  forever.setAttribute("aria-pressed", String((ui.effort.value || inheritedEffort) === "persistent"));
  goalView = r.goal;
  goalButton.hidden = !id || !r.controls;
  goalButton.textContent = r.goal ? "Goal · " + (goalState[r.goal.status] || r.goal.status) : "＋ Goal";
  goalButton.disabled = controlPending || r.goal === undefined;
  firstButton.hidden = !r.controls || !r.busy || (!r.desktop && !r.canStop);
  firstButton.disabled = controlPending;
  ui.steer.textContent="插话";
  stopRequest.hidden=!r.desktopRunning;
  stopRequest.disabled=!!r.stopRequested;
  stopRequest.textContent=r.stopRequested?"已请求停止":"请求停止";
  ui.stop.title="中断当前轮，保留待发消息";
}
forever.onclick = async () => {
  if (sending || saving || controlPending) return;
  const old = ui.effort.value;
  const on = (old || inheritedEffort) === "persistent";
  if (!on) previousEffort = old;
  const normal = previousEffort || (inheritedEffort === "persistent" ? "high" : "");
  ui.effort.value = on ? normal : "persistent";
  if (id) await ui.effort.onchange();
  forever.setAttribute("aria-pressed", String((ui.effort.value || inheritedEffort) === "persistent"));
};
firstButton.onclick = () => submitMessage("front");
goalButton.onclick = async () => {
  if (!id || controlPending || sending || saving || goalView === undefined) return;
  const key = id, g = goalView;
  const dialog = el("dialog","","pocket-goal");
  const heading = el("strong",g ? "Goal · "+goalState[g.status] : "创建 Goal");
  const cancel = el("button","关闭");
  cancel.onclick = () => dialog.close();
  dialog.append(heading);
  const field=el("textarea","");
  if (g) {
    for(const line of g.digest||[])dialog.append(el("p",line.label+" · "+line.text));
    if(g.status==="active" && g.position!=null){
      const pause=el("button",g.position?"暂停请求已排队":"插队请求暂停");
      pause.disabled=!!g.position;
      pause.onclick=async()=>{
        if(id!==key || sending || saving || controlPending)return;
        pause.disabled=true;
        const r=await api("pauseFirst",{token:g.key});
        if(r){alert(r.result);dialog.close();read()}else{pause.disabled=false;error.textContent=ui.error.textContent}
      };
      dialog.append(pause);
    }
    dialog.append(el("p",g.objective),el("small","已用 "+g.tokensUsed+" tokens"+(g.tokenBudget==null?"":" / "+g.tokenBudget)));
  } else {
    field.placeholder="输入目标和完成标准"; field.rows=5; field.maxLength=4000;
    dialog.append(field);
  }
  dialog.append(el("small","激活目标可能持续消耗额度。暂停 Goal 不会打断当前轮。"));
  const error = el("div","","goal-error");
  dialog.append(error);
  function action(label,operation) {
    const button=el("button",label);
    button.onclick=async()=>{
      if (key!==id || controlPending || sending || saving) return;
      if (!g && !field.value.trim()) { error.textContent="请填写目标"; return; }
      if (operation==="clear" && !confirm("清除此 Goal？对话内容会保留。")) return;
      controlPending=true;
      for(const b of dialog.querySelectorAll("button")) b.disabled=true;
      try {
        const answer=await api("goal",{token:g?.key||"",operation,objective:g?undefined:field.value.trim()});
        if(answer) { dialog.close(); if(id===key) read(); }
        else error.textContent=ui.error.textContent || "操作未确认，请刷新核对";
      } finally {
        controlPending=false;
        for(const b of dialog.querySelectorAll("button")) b.disabled=false;
        goalButton.disabled=goalView===undefined;
      }
    };
    dialog.append(button);
  }
  if (!g) action("创建并激活","create");
  else {
    if (g.status==="active") action("暂停目标","pause");
    if (["paused","blocked"].includes(g.status)) action("恢复目标","resume");
    if (g.status!=="complete") action("标记完成","complete");
    if (["paused","complete","blocked"].includes(g.status)) action("清除目标","clear");
  }
  dialog.append(cancel);
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);dialog.showModal();
};
function showQueue(r) {
  drawControls(r);
  targetTurn = r.targetTurn;
  ui.steer.hidden = !(r.canSteer ?? r.canStop);
  ui.steer.title = r.desktop ? "尝试插入桌面当前轮。失败时保留草稿" : "补充到当前回复";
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
    if (i > 0 && r.controls) {
      const promote = el("button","置顶");
      promote.type = "button";
      const key = id;
      promote.onclick = async () => {
        if (key !== id || controlPending || sending || saving) return;
        controlPending = true;
        try { await api("promote",{queueKey:q.key}); }
        finally { controlPending = false; if (key === id) read(); }
      };
      row.append(promote);
    }
    if (q.removable)
      row.append(
        removeButton("撤回排队消息", async () => {
          if (await api("cancelQueued", { queueKey: q.key })) read();
        }),
      );
    ui.outbox.append(row);
  }
  ui.queueNotice.textContent = r.queueError || (r.desktop
    ? "桌面接管中 · 插队在当前轮结束后执行，强度沿用桌面设置"
    : r.busy ? "插话补充本轮 · 插队优先下一轮 · 中断保留队列" : "");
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
  persistent: "∞ 持续工作",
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
  drawControls(r);
  ui.effortStatus.textContent =
    (r.currentEffort ? (r.busy ? "当前" : "最近") : "默认") +
    " · " +
    effortName(r.currentEffort || r.defaultEffort);
}
ui.effort.onchange = async () => {
  if (!id) {
    forever.setAttribute("aria-pressed",String((ui.effort.value || inheritedEffort)==="persistent"));
    return;
  }
  if (saving || sending) return;
  const choice = ui.effort.value;
  ui.effortStatus.textContent = "保存中…";
  saving = ui.effort.disabled = ui.send.disabled = true;
  effortVersion++;
  const result = await api("effort", { choice });
  if (result) lastChoice = result.choice;
  ui.effort.value = lastChoice;
  forever.setAttribute("aria-pressed",String((lastChoice || inheritedEffort)==="persistent"));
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
    sessionStorage.setItem(prefix+"last", key);
    localStorage.setItem(prefix+"last", key);
  } else {
    sessionStorage.removeItem(prefix+"last");
    localStorage.removeItem(prefix+"last");
  }
}
function el(tag, text, cls = "") {
  const e = document.createElement(tag);
  e.textContent = text;
  e.className = cls;
  return e;
}
let windowsFeedDown = false, windowsUnavailable = false, retryingWindows = false;
const connectionNote = el("div","","queueNotice");
connectionNote.hidden = true;

ui.error.after(connectionNote);
function windowsNote() {
  if (!windowsMode) return;
  connectionNote.hidden = !(windowsFeedDown || windowsUnavailable);
  connectionNote.replaceChildren();
  if (connectionNote.hidden) return;
  const note = el("small", windowsUnavailable ? "无法读取 Windows · 检查手机 Tailscale 连接" : "Windows 推送重连中 · 定时刷新已开启");
  connectionNote.append(note);
  if (windowsUnavailable) {
    const direct = el("a",location.origin===relayOrigin ? "用原入口连接 Windows" : "直接打开 Windows Pocket");
    direct.href = location.origin===relayOrigin ? macOrigin+"/#windows" : endpoint+"/";
    direct.target="_blank";
    direct.rel="noopener noreferrer";
    connectionNote.append(direct);
  }
}
async function api(action, data = {}) {
  const probe = windowsMode && ["read","list","peek"].includes(action);
  let reached = false;
  try {
    const r = await fetch(endpoint + "/api", {
      signal: AbortSignal.timeout(14000),
      method: "POST",
      headers: { "X-Pocket": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ action, id, ...data }),
    });
    if (!r.ok) throw Error("连接失败，HTTP "+r.status);
    if (probe) { reached=true; windowsUnavailable=false; windowsNote(); }
    const result = await r.json();
    if (result.error && action!=="receipt" && action!=="send") throw Error(result.error);
    if (windowsMode && !canStream && result.viewStream === true) {
      canStream = true;
      watchScreen();
    }
    if (action !== "history") ui.error.textContent = "";
    return result;
  } catch (e) {
    if (action === "history") return null;
    if (probe && !reached) {
      windowsUnavailable = true;
      windowsNote();
      return null;
    }
    ui.error.textContent = windowsMode && e instanceof TypeError ? "Windows 未连接，请检查Windows上的 Pocket 更新和 Tailscale，再点刷新" : e.message;
    return null;
  }
}
async function list(more = false) {
  const r = await api("list", { cursor: more ? cursor : null });
  if (!r) return;
  ui.model.textContent = r.model + (r.fast ? " · Fast" : "");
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
        t.project + (t.goalStatus==="active"?" · Goal 进行中":t.goalStatus==="paused"?" · Goal 已暂停":"") + (t.waiting ? " · 等待确认" : t.busy ? " · 运行中" : ""),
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
  if (sending || saving || controlPending) return;
  const version = ++effortVersion;
  ui.effortBar.hidden = true;
  ui.effort.value = lastChoice = "";
  drafts.set(id, ui.input.value);
  previousEffort = "";
  id = next;
  watchScreen();
  showFiles();
  showQueue({ busy: false });
  busy = false;
  if (id !== "") rememberChat(id);
  revision = undefined;
  ui.title.textContent = title;
  ui.input.value = drafts.get(id) || "";
  ui.logo.hidden = ui.home.hidden = id !== null;
  ui.back.hidden = ui.chat.hidden = ui.foot.hidden = id === null;
  resetTimeline();
  ui.approval._stamp=null;
  ui.approval.replaceChildren();
  ui.progress.textContent = id ? "加载中…" : "新会话 · " + device;
  ui.send.disabled = !!id;
  ui.send.hidden = false;
  ui.stop.hidden = true;
  if (id === null) list();
  else if (id) { if (!watching) read(); }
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
    setTimeout(read, key === id ? 80 : 0);
  }
  if (!r || key !== id || sending || saving || version !== effortVersion)
    return;
  paintView(r);
}
let timeline = null;
const latestButton = el("button","↓ 回到最新","to-latest");
latestButton.type = "button";
latestButton.hidden = true;
ui.chat.after(latestButton);
latestButton.onclick = () => { ui.chat.scrollTop = ui.chat.scrollHeight; };
function resetTimeline() {
  timeline = null;
  latestButton.hidden = true;
  ui.chat.replaceChildren();
}
function startTimeline() {
  const more = el("button","加载更早的 20 轮","load-older");
  more.type = "button";
  const past = el("div","","past-turns"), live = el("div","","live-turns");
  const state = {more,past,live,seen:new Set(),liveIds:[],cursor:null,loading:false,expanded:false,previous:0};
  timeline = state;
  more.onclick = () => loadEarlier(state);
  ui.chat.replaceChildren(more,past,live);
  return state;
}
function moreLabel(state) {
  state.more.hidden = !state.cursor && !state.expanded;
  state.more.disabled = state.loading || !state.cursor;
  state.more.textContent = state.loading ? "加载中…" : state.failed ? "加载失败，点此重试" : state.cursor ? "加载更早的 20 轮" : "已到最早一轮";
}
ui.chat.addEventListener("scroll", () => {
  const state = timeline, box = ui.chat;
  if (!state) return;
  latestButton.hidden = box.scrollHeight - box.scrollTop - box.clientHeight < 300;
  const top = Math.max(0,box.scrollTop);
  if (top < 170 && top < state.previous && !state.failed) loadEarlier(state);
  state.previous = top;
}, {passive:true});
async function loadEarlier(state) {
  if (!id || state !== timeline || state.loading || !state.cursor) return;
  const key = id, cursor = state.cursor;
  state.loading = state.expanded = true;
  state.failed = false;
  moreLabel(state);
  const page = await api("history",{cursor,id:key});
  if (state !== timeline || id !== key) return;
  state.loading = false;
  if (!page || !Array.isArray(page.messages) || !Array.isArray(page.turnIds) || page.historyCursor === cursor) {
    state.failed = true;
    moreLabel(state);
    state.more.textContent = "加载失败，点此重试";
    return;
  }
  const box = ui.chat;
  const anchor = state.past.firstElementChild || state.live;
  const before = anchor.getBoundingClientRect().top;
  const visible = {has: turn => state.seen.has(turn) || state.liveIds.includes(turn)};
  const batch = document.createDocumentFragment();
  for (const m of page.messages) {
    if (!visible.has(m.turnId)) batch.append(messageNode(m));
  }
  for (const turn of page.turnIds) if (!visible.has(turn)) state.seen.add(turn);
  state.cursor = page.historyCursor;
  state.past.prepend(batch);
  moreLabel(state);
  box.scrollTop += anchor.getBoundingClientRect().top - before;
  state.previous = box.scrollTop;
}
function paintTimeline(view,nodes) {
  const s = timeline || startTimeline();
  const ids = view.turnIds || [];
  if (s.expanded && s.liveIds.length && ids.length && !ids.some(t => s.liveIds.includes(t))) {
    // A long disconnect can leave a gap larger than the entire live window.
    // Start a new contiguous page chain instead of hiding missing turns.
    s.expanded = false;
    s.failed = false;
    s.seen.clear();
    s.past.replaceChildren();
    if (s.loading) { resetTimeline(); return paintTimeline(view,nodes); }
  }
  if (!s.expanded) s.cursor = view.historyCursor;
  else if (s.liveIds.length && ids.length && !ids.includes(s.liveIds[0])) {
    // Archive only turns that rolled out of the live window.
    const old = [...s.live.children];
    for (const node of old) {
      const turn = node.dataset.turnId;
      if (turn && !ids.includes(turn) && !s.seen.has(turn)) s.past.append(node);
    }
    for (const turn of s.liveIds) if (!ids.includes(turn)) s.seen.add(turn);
  }
  s.liveIds = ids;
  moreLabel(s);
  s.live.replaceChildren(...nodes);
}
function messageNode(m) {
    const article=el("article",m.text,m.user?"user":"assistant");
    for(const f of m.files || []) {
      if(f.unavailable){article.append(el("small",f.name+" · 原链接不可用，文件可能已移动或不在可下载范围","delivery"));continue}
      if(!/^[a-f0-9-]{36}$/.test(f.ticket)) continue;
      const link=el("a","","delivery");
      link.href=endpoint+"/download/"+f.ticket;
      link.download=f.name;
      link.referrerPolicy="no-referrer";
      const size=f.size<1024?f.size+" B":f.size<1048576?Math.ceil(f.size/1024)+" KB":(f.size/1048576).toFixed(1)+" MB";
      link.append(el("strong",f.relative),el("small","↓ 下载文件 · "+size+" · "+device));
      article.append(link);
    }
  if (m.turnId) article.dataset.turnId = m.turnId;
  return article;
}
function paintView(r) {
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
  const nodes = r.messages.map(messageNode);
  const panel = activityPanel(r);
  if (panel) nodes.splice(r.insertAt, 0, panel);
  paintTimeline(r,nodes);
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
  renderRequests(r);
  if (follow) box.scrollTop = box.scrollHeight;
}
function renderRequests(r) {
  const list = [...(r.requests||[]),...(r.questions||[])];
  const stamp=JSON.stringify([id,list,r.revision]);
  if(ui.approval._stamp===stamp)return;
  ui.approval._stamp=stamp;
  ui.approval.replaceChildren();
  for (const a of list) {
    if(a.questions?.length){
      const panel=el("div","","questionCard");
      const getters=a.questions.map((q,i)=>{
        const group=el("div","","questionGroup");
        group.append(el("strong",q.title||q.question));
        const buttons=[];
        let selected=null;
        function select(button){
          selected=button;
          for(const b of buttons)b.setAttribute("aria-pressed",String(b===button));
        }
        const field=el("input","");
        field.type=q.isSecret?"password":"text";
        field.maxLength=4000;
        field.autocomplete="off";
        field.placeholder=q.options?.length?"或填写其他回答":"输入回答";
        field.oninput=()=>select(null);
        for(const opt of q.options||[]){
          const label=typeof opt==="string"?opt:opt.label;
          const b=el("button",label);
          b.type="button"; b.value=label;
          b.setAttribute("aria-pressed","false");
          if(opt.description)b.append(el("small",opt.description));
          b.onclick=()=>{field.value="";select(b)};
          buttons.push(b);group.append(b);
        }
        if(!buttons.length || q.isOther || !a.token)group.append(field);
        panel.append(group);
        return ()=>selected?.value || field.value.trim();
      });
      const send=el("button",a.token?"提交回答":"发送回答","replyChoice");
      const hint=el("div","","answerStatus");
      send.type="button";
      const key=id;
      send.onclick=async()=>{
        if(key!==id || sending || saving || controlPending || !panel.isConnected)return;
        const answers=getters.map(get=>get());
        if(answers.some(v=>!v)){hint.textContent="请回答全部问题";return}
        send.disabled=true;
        try {
          if(a.token){
            const ok=await api("answer",{token:a.token,answers});
            if(ok?.answered)panel.remove();
            else hint.textContent=ui.error.textContent||"提交未确认，请刷新核对";
            if(key===id)read();
          } else {
            if(ui.input.value.trim() || selectedFiles().length){
              hint.textContent="请先处理输入框里的草稿或附件，再提交回答";return;
            }
            ui.input.value=a.questions.map((q,i)=>q.title+" — "+answers[i]).join("\n");
            if(ui.input.value.length>12000){hint.textContent="回答过长，请在输入框编辑后发送";return}
            await submitMessage(!ui.steer.hidden?"steer":busy?"front":"send");
          }
        } finally {send.disabled=false}
      };
      panel.append(send,hint);ui.approval.append(panel);continue;
    }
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
    sending || controlPending ||
    saving ||
    ui.send.disabled
  )
    return;
  const turn = targetTurn, originalRevision=revision;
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
    prefix+"pending",
    JSON.stringify({ ticket, id, message, choice, files }),
  );
  ui.progress.textContent = "发送中…";
  ui.input.readOnly = true;
  let r = await api("send", {
    message,
    mode,
    targetTurn: turn,
    attachments: files.map((f) => f.token),
    revision:originalRevision,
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
      ? device + " 已收到 · 正在续接原对话"
      : device + " 已收到 · 正在创建对话";
    await new Promise((resolve) => setTimeout(resolve, 500));
    r = await api("receipt", { ticket });
  }
  ui.steer.disabled = ui.attach.disabled = ui.input.readOnly = false;
  sending = ui.effort.disabled = false;
  if (!r || r.pending || !r.id || (id && r.id !== id)) {
    if (!r?.pending) sessionStorage.removeItem(prefix+"pending");
    ui.send.disabled = !!id && revision === undefined;
    ui.progress.textContent = r?.error || "发送未确认，请先核对对话记录";
    if(r?.error) {ui.queueNotice.hidden=false;ui.queueNotice.textContent=r.error;alert(r.error)}
    if(id)read();
    return;
  }
  ui.send.disabled = !r.steered && !r.queued;
  const display =
    message ||
    selectedFiles()
      .map((f) => "附件 · " + f.name)
      .join("\n");
  if (!id) ui.title.textContent = display.slice(0, 36);
  for (const f of selectedFiles()) if (f.url) URL.revokeObjectURL(f.url);
  filesByChat.delete(id);
  showFiles();
  sessionStorage.removeItem(prefix+"pending");
  drafts.delete(id);
  id = r.id;
  watchScreen();
  rememberChat(id);
  if(r.notice)alert(r.notice);
  ui.progress.textContent = r.queued
    ? "已排队"
    : r.steered
      ? "已补充到当前回复"
      : device + " 已收到";
  ui.input.value = "";
  if (!r.queued) (timeline?.live || ui.chat).append(el("article", display, "user"));
  ui.chat.scrollTop = ui.chat.scrollHeight;
  read();
}
ui.stop.onclick = async () => {
  if(!targetTurn||ui.stop.disabled)return;
  const key=id;
  ui.stop.disabled=true;
  try{
    const result=await api("stop",{targetTurn});
    if(key===id&&!result)alert(ui.error.textContent||"未确认打断，请刷新");
  }finally{ui.stop.disabled=false;if(key===id)read()}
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
let timer, events, watching, fallbackTimer, lastPush = 0;
function watchScreen() {
  const key = canStream && id || "";
  if (events && watching === key && events.readyState !== 2) return;
  watching = key;
  events?.close();
  clearTimeout(timer);
  clearTimeout(fallbackTimer);
  timer = null;
  lastPush = 0;
  const stream = events = new EventSource(endpoint + "/events" + (key ? "/" + key : ""));
  if (key) {
    fallbackTimer = setTimeout(() => {
      if (stream === events && !lastPush && !sending && !saving) read();
    }, 2200);
    stream.addEventListener("view", (e) => {
      if(stream!==events || id!==key || document.hidden)return;
      if(reading){dirty=true;return}
      if(sending||saving)return;
      const view = JSON.parse(e.data);
      if (!view.messages) return;
      clearTimeout(fallbackTimer);
      lastPush = Date.now();
      ui.error.textContent = "";
      paintView(view);
    });
    stream.addEventListener("retryread", () => {
      if (stream === events && !sending && !saving && !document.hidden) read();
    });
  }
  stream.onmessage = (e) => {
    if (stream === events && !timer && (id === null || e.data === id))
      timer = setTimeout(() => { timer = null; refresh(); }, id ? 250 : 1600);
  };
  let connectedOnce = false;
  stream.onopen = () => {
    if (windowsMode) { windowsFeedDown=false; windowsNote(); }
    if (!key && (connectedOnce || ui.error.textContent)) refresh();
    connectedOnce = true;
  };
  stream.onerror = () => {
    if (stream !== events) return;
    if (windowsMode) { windowsFeedDown=true; windowsNote(); return; }
    ui.error.textContent = device + " 连接中断，请检查服务后刷新";
  };
}
document.onvisibilitychange = () => {
  if (!document.hidden) { watchScreen(); refresh(); }
};
icons();
const pending = sessionStorage.getItem(prefix+"pending");
const last = sessionStorage.getItem(prefix+"last") || localStorage.getItem(prefix+"last");
const screenKey = prefix+"screen";
const resumeScreen = sessionStorage.getItem(screenKey);
sessionStorage.removeItem(screenKey);
sessionStorage.removeItem(prefix+"drafts");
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
} else if (resumeScreen !== null) {
  const target = JSON.parse(resumeScreen);
  if (target === null) list();
  else openChat(target,target ? "正在恢复对话" : "新会话");
} else if (last) openChat(last, "正在恢复对话");
else list();
watchScreen();
if (windowsMode) setInterval(async () => {
  if (document.hidden || sending || saving || reading || checking || retryingWindows ||
      !(windowsUnavailable || windowsFeedDown) || id === "") return;
  if (events?.readyState === 2) watchScreen();
  if (!windowsUnavailable && busy && id) return;
  retryingWindows = true;
  try { await refresh(); } finally { retryingWindows = false; }
},5000);
let checking = false;
setInterval(async () => {
  if (document.hidden || !id || sending || reading || checking || retryingWindows || windowsUnavailable) return;
  if (watching && Date.now() - lastPush < 3000 && busy && !ui.error.textContent) return;
  if (busy || (watching && (!revision || ui.error.textContent))) return read();
  if (!revision || ui.error.textContent) return;
  const key = id;
  checking = true;
  const r = await api("peek", { revision, token:goalView?.key });
  checking = false;
  if (key === id && r?.changed && !sending) read();
}, 1800);
