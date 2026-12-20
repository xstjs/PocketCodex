import { isIPv4 } from "node:net";
import { resolve } from "node:path";
import { statSync } from "node:fs";

export function readConfig(env = process.env) {
  const address = env.POCKET_HOST || "127.0.0.1";
  const phone = env.POCKET_PHONE || "";
  const port = Number(env.POCKET_PORT || 8877);
  const cwd = resolve(import.meta.dirname, env.POCKET_WORKDIR || ".");
  if (!isIPv4(address) || address === "0.0.0.0" || (phone && !isIPv4(phone)))
    throw Error("请使用明确的 IPv4 地址");
  if (address !== "127.0.0.1" && (!phone || phone === address))
    throw Error("远程模式请配置独立的 POCKET_PHONE 地址");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("POCKET_PORT 无效");
  if (!statSync(cwd).isDirectory()) throw Error("工作目录无效");
  const usage = env.POCKET_USAGE_URL ? new URL(env.POCKET_USAGE_URL) : null;
  if (usage && (!["http:", "https:"].includes(usage.protocol) || usage.username || usage.password))
    throw Error("请使用不带凭据的 HTTP(S) 用量页地址");
  function link(value, originOnly=false) {
    if (!value) return "";
    const u=new URL(value);
    if (!["http:","https:"].includes(u.protocol)||u.username||u.password||
        (originOnly && u.href!==u.origin+"/")) throw Error("Invalid Pocket URL");
    return originOnly ? u.origin : u.href;
  }
  const links = {windows:link(env.POCKET_WINDOWS_ORIGIN,true),relay:link(env.POCKET_RELAY_ORIGIN,true),
    training:link(env.POCKET_TRAINING_URL),usage:usage?.href,mac:"http://"+address+":"+port};
  return { links, address, phone, port, cwd, cli: env.POCKET_CODEX || "codex", usage: usage?.href };
}
