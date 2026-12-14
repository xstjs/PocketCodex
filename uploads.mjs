import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile, chmod } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const root = resolve(import.meta.dirname, "uploads");
const limit = 25 * 1024 * 1024;
export async function upload(req) {
  const size = Number(req.headers["content-length"]);
  if (!Number.isSafeInteger(size) || size < 1 || size > limit)
    throw Error("请选择非空文件，每个最大 25 MB");
  const name = basename(decodeURIComponent(req.headers["x-file-name"] || ""))
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}_.() -]/gu, "_")
    .replace(/^[. ]+/, "")
    .trim();
  if (!name || Buffer.byteLength(name) > 210) throw Error("文件名无效或过长");
  const chunks = [];
  let seen = 0;
  for await (const chunk of req) {
    seen += chunk.length;
    if (seen > limit) throw Error("文件太大");
    chunks.push(chunk);
  }
  if (seen !== size) throw Error("上传未完成");
  const data = Buffer.concat(chunks);
  const token = randomUUID();
  const dir = resolve(root, token);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = resolve(dir, name);
  await writeFile(file, data, { flag: "wx", mode: 0o600 });
  const magic = data.subarray(0, 16).toString("hex");
  let photo =
    magic.startsWith("89504e470d0a1a0a") ||
    magic.startsWith("ffd8ff") ||
    (magic.startsWith("52494646") && magic.slice(16, 24) === "57454250") ||
    magic.startsWith("47494638")
      ? file
      : null;
  if (
    /^ftyp(heic|heix|mif1|msf1|hevc|hevx)/.test(data.toString("ascii", 4, 12))
  ) {
    const converted = resolve(dir, ".preview.jpg");
    try {
      await promisify(execFile)(
        "/usr/bin/sips",
        ["-s", "format", "jpeg", file, "--out", converted],
        { timeout: 25000 },
      );
      await chmod(converted, 0o600);
      photo = converted;
    } catch {
      throw Error("照片转换失败，请使用 JPEG 或 PNG");
    }
  }
  await writeFile(
    resolve(dir, ".info"),
    JSON.stringify({ file, photo, name }),
    { mode: 0o600, flag: "wx" },
  );
  return { token, name, photo: !!photo };
}

export async function makeInput(message, attachments = []) {
  if (!Array.isArray(attachments) || attachments.length > 6)
    throw Error("每条最多 6 个附件");
  const files = [];
  for (const token of attachments) {
    if (typeof token !== "string" || !/^[a-f0-9-]{36}$/.test(token))
      throw Error("附件无效");
    const meta = await readFile(resolve(root, token, ".info"), "utf8").catch(
      () => null,
    );
    if (!meta) throw Error("附件已失效，请重新上传");
    files.push(JSON.parse(meta));
  }
  const text = [message, ...files.map((f) => "[Pocket 附件] " + f.file)]
    .filter(Boolean)
    .join("\n");
  if (!text) throw Error("请输入消息或添加附件");
  return [
    { type: "text", text },
    ...files
      .filter((f) => f.photo)
      .map((f) => ({ type: "localImage", path: f.photo })),
  ];
}

export function displayInput(input) {
  return input
    .map((c) => {
      if (c.type === "localImage" || c.type === "image") return "[图片]";
      if (!c.text) return "[附件]";
      return c.text
        .split("\n")
        .map((line) =>
          line.startsWith("[Pocket 附件] " + root + "/")
            ? "附件 · " + basename(line)
            : line,
        )
        .join("\n");
    })
    .join("\n");
}
