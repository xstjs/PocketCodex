import test from "node:test";
import assert from "node:assert/strict";
import {changeGoal, moveFirst} from "./controls.mjs";

test("goal actions require fresh state, explicit user origin and preserve budget",async()=>{
  let goal=null;
  async function call(method,args){
    if(method==="thread/goal/get")return {goal};
    assert.equal(args.origin,"user");
    assert.ok(!("tokenBudget" in args));
    if(method==="thread/goal/clear")goal=null;
    else goal={...goal,...args};
    return {goal};
  }
  const change=(key,op)=>changeGoal(call,"chat",key,op,"test");
  let state=await change("","create");
  await assert.rejects(change("","pause"));
  for(const op of ["pause","resume","complete","clear"])state=await change(state.goal.key,op);
  assert.equal(state.goal,null);
});
test("promote one message, preserve all others, fail closed on partial queue",async()=>{
  let ids=["1","2","3"], nextCursor=null;
  async function call(method,params){
    if(method==="thread/queue/reorder")ids=params.queuedSubmissionIds;
    return {data:ids.map(id=>({id})),nextCursor};
  }
  await moveFirst(call,"chat","3");
  assert.deepEqual(ids,["3","1","2"]);
  nextCursor="more";
  await assert.rejects(moveFirst(call,"chat","2"));
  assert.deepEqual(ids,["3","1","2"]);
});
