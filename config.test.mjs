import test from "node:test";
import assert from "node:assert/strict";
import { readConfig } from "./config.mjs";

test("local defaults work without a private config", () => {
  const c = readConfig({});
  assert.equal(c.address, "127.0.0.1");
  assert.equal(c.cwd, import.meta.dirname);
  assert.equal(c.usage, undefined);
});
test("remote access requires explicit device addresses", () => {
  const remote = { POCKET_HOST: "192.0.2.10", POCKET_PHONE: "192.0.2.11" };
  assert.equal(readConfig(remote).phone, remote.POCKET_PHONE);
  for (const address of ["", remote.POCKET_HOST, "invalid"])
    assert.throws(() => readConfig({ ...remote, POCKET_PHONE: address }));
  assert.throws(() => readConfig({ ...remote, POCKET_HOST: "0.0.0.0" }));
});
test("reject invalid ports and usage links", () => {
  for (const port of ["0", "65536", "1.5", "abc"])
    assert.throws(() => readConfig({ POCKET_PORT: port }));
  for (const url of ["file:///tmp", "https://name@example.org"])
    assert.throws(() => readConfig({ POCKET_USAGE_URL: url }));
});
test("optional device links use explicit origins",()=>{
  assert.equal(readConfig({}).links.windows,"");
  assert.equal(readConfig({POCKET_WINDOWS_ORIGIN:"http://example.org:8877/"}).links.windows,"http://example.org:8877");
  for(const v of ["javascript:x","https://u@example.org","https://example.org/path"])
    assert.throws(()=>readConfig({POCKET_WINDOWS_ORIGIN:v}));
});
