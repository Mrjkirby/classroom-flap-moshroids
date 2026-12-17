import test from 'node:test';
import assert from 'node:assert/strict';
import {createLlpLaunch} from '../src/auth/llp-launch.mjs';
import {createGameSessions} from '../src/auth/game-sessions.mjs';
import worker from '../edge-staging/worker.mjs';
import {gameOrigin} from '../src/hosted-client.mjs';

const roomId='classroom', body={loginName:'pilot',pin:'0123',roomId};
const login='/api/llp/login', renew='/api/llp/renew', logout='/api/llp/logout';
function setup() {
  const state={now:500, student:{studentId:'fixture-id',loginName:'pilot',active:true}, mustChangePin:false,
    games:[{gameId:'snake',enabled:true}]};
  const clock=()=>state.now;
  const call=async(action,fields)=>{
    if (action==='studentLogin') assert.deepEqual(fields,{loginName:'pilot',pin:'0123'});
    else assert.deepEqual(fields,{sessionToken:'private-fixture'});
    if (action==='eduGetGameRegistry') return {games:state.games};
    assert.ok(['studentLogin','getStudentSession'].includes(action));
    return {sessionToken:'private-fixture',student:state.student,mustChangePin:state.mustChangePin};
  };
  const auth=createLlpLaunch({call,clock});
  const post=(path,data,cookie,origin=gameOrigin)=>auth.request(path,data,cookie,origin);
  const consume=(grant,extra)=>auth.consume({origin:gameOrigin,accessToken:grant.accessToken,roomId,...extra});
  return {auth,post,consume,state,sessions:createGameSessions({clock})};
}
test('native grant is single-use, origin/room bound and LLP secrets stay server-side',async()=>{
  const {post,consume,state}=setup();
  const result=await post(login,body);
  assert.match(result.cookie,/Secure; HttpOnly; SameSite=Strict/);
  assert.doesNotMatch(JSON.stringify(result),/private-fixture|fixture-id|pilot/);
  assert.throws(()=>consume(result.body,{roomId:'classroom-teams'}));
  assert.throws(()=>consume(result.body,{origin:'https://mrjkirby.github.io'}));
  assert.equal(consume(result.body).studentId,'fixture-id');
  assert.throws(()=>consume(result.body));
  const next=await post(renew,{roomId,tab:result.body.tab},result.cookie);
  state.now+=60000;
  assert.throws(()=>consume(next.body));
});
test('sign-out invalidates resume and renewal, refresh requires cookie and tab together',async()=>{
  const {post,consume,sessions}=setup();
  const result=await post(login,body), data={roomId,tab:result.body.tab};
  const session=sessions.create(consume(result.body),roomId,gameOrigin);
  await assert.rejects(post(renew,data));
  await assert.rejects(post(renew,{...data,tab:'other'},result.cookie));
  await assert.rejects(post(renew,{...data,roomId:'classroom-1vw'},result.cookie));
  await post(logout,data,result.cookie);
  await assert.rejects(post(renew,data,result.cookie));
  assert.throws(()=>sessions.resume(session.resumeToken,roomId,gameOrigin));
});
test('teacher closure wins over legacy fallback, no unregistered or disabled entry',async()=>{
  const {state,post}=setup();
  state.games.push({gameId:'moshroids',enabled:false});
  await assert.rejects(post(login,body),{status:403});
  state.games=[];
  await assert.rejects(post(login,body),{status:403});
  state.games=[{gameId:'moshroids',enabled:true}];
  const r=await post(login,body);
  state.games[0].enabled=false;
  await assert.rejects(post(renew,{roomId,tab:r.body.tab},r.cookie),{status:403});
});
test('rejects substitution, malformed PIN, disabled learners, expiry and wrong origin',async()=>{
  for(const change of ['disabled','id','pin','expired']){
    const {post,state}=setup();
    await assert.rejects(post(login,{...body,studentId:'other'}));
    await assert.rejects(post(login,{...body,pin:'123'}));
    await assert.rejects(post(login,body,'','https://other.example'));
    const r=await post(login,body);
    if(change==='disabled')state.student.active=false;
    if(change==='id')state.student.studentId='changed';
    if(change==='pin')state.mustChangePin=true;
    if(change==='expired')state.now+=3600000;
    await assert.rejects(post(renew,{roomId,tab:r.body.tab},r.cookie));
  }
});
test('edge allows native login only from its own enabled host and forwards only the game cookie',async()=>{
  let calls=0;
  const env={MOSHROIDS_SERVE_CLIENT:'true',MOSHROIDS_AUTH_STAGING:{fetch(req){
    calls++;assert.equal(req.url,'http://moshroids-realtime:8794/api/llp/login');
    assert.equal(req.headers.get('cookie'),'__Host-mosh='+'a'.repeat(64));
    assert.equal(req.headers.get('origin'),gameOrigin);
    return new Response('ok');
  }}};
  const request=(origin=gameOrigin)=>new Request(gameOrigin+login,{method:'POST',
    headers:{origin,'content-type':'application/json',cookie:'other=x; __Host-mosh='+'a'.repeat(64)},body:'{}'});
  assert.equal((await worker.fetch(request(),{})).status,404);
  assert.equal((await worker.fetch(request('https://mrjkirby.github.io'),env)).status,403);
  assert.equal((await worker.fetch(request(),env)).status,200);
  assert.equal(calls,1);
});
