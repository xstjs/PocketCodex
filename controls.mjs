import { createHash } from "node:crypto";

export async function getGoal(call, threadId) {
  const {goal} = await call("thread/goal/get", {threadId});
  if (!goal) return null;
  const {objective, status, tokenBudget, tokensUsed, createdAt, updatedAt} = goal;
  const key = createHash("sha256").update(JSON.stringify(
    [threadId, createdAt, updatedAt, objective, status, tokenBudget])).digest("hex");
  return {objective, status, tokenBudget, tokensUsed, key};
}

export async function changeGoal(call, threadId, token, operation, objective) {
  const goal = await getGoal(call, threadId);
  if (token !== (goal?.key ?? "")) throw Error("Goal 已变化，请刷新后再操作");
  const args = {threadId, origin:"user"};
  if (operation === "create" && !goal) {
    if (typeof objective !== "string" || !objective.trim() || objective.length > 4000)
      throw Error("请输入 1–4000 字的目标");
    args.objective = objective.trim();
    args.status = "active";
  } else if (operation === "pause" && goal?.status === "active") args.status = "paused";
  else if (operation === "resume" && ["paused","blocked"].includes(goal?.status)) args.status = "active";
  else if (operation === "complete" && goal && goal.status !== "complete") args.status = "complete";
  else if (operation === "clear" && goal && ["paused","complete","blocked"].includes(goal.status)) {
    await call("thread/goal/clear", args);
  } else throw Error("当前状态不支持此操作，请先刷新");
  if (args.status) await call("thread/goal/set", args);
  const saved = await getGoal(call, threadId);
  if ((saved?.status ?? null) !== (args.status ?? null))
    throw Error("未确认 Goal 状态，请刷新核对");
  return {goal:saved};
}

export async function moveFirst(call, threadId, key) {
  const params = {threadId,limit:100};
  const {data,nextCursor} = await call("thread/queue/list", params);
  const ids = data.map(q => q.id);
  if (nextCursor || !ids.includes(key)) throw Error("队列有变化或过长，请刷新核对");
  if (ids[0] !== key) await call("thread/queue/reorder", {
    threadId, queuedSubmissionIds:[key, ...ids.filter(id => id !== key)]
  });
  const latest = await call("thread/queue/list",params);
  if (latest.data[0]?.id !== key) throw Error("队首已变动，请核对队列");
  return {first:true};
}
