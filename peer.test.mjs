import test from "node:test";
import assert from "node:assert/strict";
import {peerGate} from "./peer.mjs";
test("Only the selected phone and origin may use the secondary UI",()=>{
  const config={address:"127.0.0.1",phone:"127.0.0.2",port:8877};
  const origin="http://localhost:8877", host="127.0.0.1:8877";
  const gate=peerGate(origin,config);
  const req={socket:{remoteAddress:config.phone},headers:{origin,host},method:"GET",url:"/events/"+"a".repeat(36)};
  const res={setHeader(){}};
  assert(gate(req,res));
  assert(gate({...req,method:"OPTIONS",url:"/api"},res));
  assert(gate({...req,method:"POST",url:"/upload"},res));
  for (const delta of [{url:"/"},{url:"/events/all"},{method:"POST"},{headers:{origin,host:"bad"}},{headers:{origin:"null",host}},{socket:{remoteAddress:config.address}}])
    assert(!gate({...req,...delta},res));
  assert(!peerGate("",config)(req,res));
  assert.throws(()=>peerGate("*",config));
});
