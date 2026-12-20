import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { subscribe } from "./push.mjs";
test("first view, coalesced updates, deduplication and close", async () => {
  const res = new EventEmitter(), writes = [];
  res.write = value => writes.push(value);
  let version=1, reads=0;
  const notify = subscribe(res,"a",async id => {
    reads++; return {id,version};
  });
  try {
    await wait(40);
    assert.equal(writes.length,1);
    notify(0); await wait(40);
    assert.equal(writes.length,1);
    version++;
    for(let i=0;i<100;i++)notify(10);
    await wait(65);
    assert.equal(writes.length,2);
    assert.equal(reads,3);
    assert.match(writes[1], /"version":2/);
  } finally { res.emit("close"); }
  notify(0);await wait(20);
  assert.equal(reads,3);
});
