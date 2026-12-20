import test from "node:test";
import assert from "node:assert/strict";
import {shellNavigation} from "./navigation.mjs";
test("only top-level GET of the public shell can change Pocket origins",()=>{
  const req={method:"GET",url:"/",headers:{"sec-fetch-site":"cross-site","sec-fetch-mode":"navigate","sec-fetch-dest":"document"}};
  assert.equal(shellNavigation(req),true);
  for(const url of ["/api","/events","/upload","/download/x","/app.js","/?x=1"])
    assert.equal(shellNavigation({...req,url}),false);
  assert.equal(shellNavigation({...req,method:"POST"}),false);
  for(const extra of [{"sec-fetch-mode":"cors"},{"sec-fetch-dest":"iframe"},{origin:"http://other.invalid"}])
    assert.equal(shellNavigation({...req,headers:{...req.headers,...extra}}),false);
});
