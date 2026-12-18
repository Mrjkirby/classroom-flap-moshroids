// TLS and DNS are confined to this browser and ephemeral loopback server.
// Never use a production student or production classroom endpoint in this test.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {createServer} from 'node:https';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {createMoshroidsServer} from '../server/src/app.mjs';
import {createLlpLaunch} from '../server/src/auth/llp-launch.mjs';
import {loadClient} from '../server/src/client-assets.mjs';
import {gameOrigin} from '../server/src/hosted-client.mjs';
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE));
const host = new URL(gameOrigin).hostname;
const dir=mkdtempSync(tmpdir()+'/mosh-browser-');
const key=dir+'/key', cert=dir+'/cert';
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN='+host],{stdio:'ignore'});
const tls=createServer({key:readFileSync(key),cert:readFileSync(cert)});
rmSync(dir,{recursive:true});
let enabled=true, checks=0, legacy=0;
const llp=createLlpLaunch({call:async(action,params)=>{
  if(action==='eduGetGameRegistry')return {games:[{gameId:'moshroids',enabled}]};
  if(action==='studentLogin'){
    if(params.pin!=='0123')return {};
    assert.equal(params.loginName,'synthetic');
  } else {
    assert.equal(action,'getStudentSession');
    assert.equal(params.sessionToken,'server-only');
    checks++;
  }
  return {sessionToken:'server-only',mustChangePin:false,student:{active:true,studentId:'fixture',loginName:'synthetic'}};
}});
const app=createMoshroidsServer({llp,allowedOrigins:[gameOrigin],serveClient:loadClient({native:true}),
  authenticate:async()=>{legacy++; throw Error('Unexpected portal request');}});
for (const event of ['request','upgrade']) tls.on(event,(...args)=>app.server.emit(event,...args));
tls.listen(0,'127.0.0.1');
await once(tls,'listening');
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-proxy-server',
  '--ignore-certificate-errors','--host-resolver-rules=MAP '+host+':443 127.0.0.1:'+tls.address().port+', MAP * ~NOTFOUND']});
try {
  for(const path of ['/','/teams/','/1vw/']){
    const page=await browser.newPage({viewport:{width:1280,height:720}});
    const errors=[],external=[];
    let sockets=0;
    page.setDefaultTimeout(12000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('websocket',()=>sockets++);
    page.on('request',req=>{if(/chatgpt\.site|github\.io|script\.google/.test(req.url())) external.push(new URL(req.url()).origin);});
    // Accelerate only the first scheduled five-minute game lease renewal.
    await page.addInitScript(()=>{
      const timer=window.setTimeout;let accelerated=false;
      window.setTimeout=(fn,ms,...args)=>{
        if(!accelerated && ms>200000 && ms<=210000){accelerated=true;ms=900;}
        return timer(fn,ms,...args);
      };
    });
    const result=await page.goto(gameOrigin+path);
    assert.equal((await result.serverAddr()).ipAddress,'127.0.0.1');
    await page.locator('#llpSignIn').waitFor();
    if(process.env.PREVIEW && path==='/')await page.screenshot({path:process.env.PREVIEW});
    assert.equal(sockets,0);
    const back=page.getByRole('link',{name:'Back to LLP Games'});
    assert.equal(await back.getAttribute('href'),'https://llp-student.mrjkirby.workers.dev/#games');
    await page.fill('[name=loginName]','synthetic');
    const submit=async pin=>{await page.fill('[name=pin]',pin);await page.click('#llpSignIn button');};
    if(path==='/'){
      await submit('1234');
      await page.getByText(/Sign in with your LLP/).waitFor();
      enabled=false;await submit('0123');
      await page.getByText(/closed this game/).waitFor();
      assert.equal(sockets,0);enabled=true;
    }
    const count=checks;
    await submit('0123');
    await page.locator('#pilotLoginOverlay.hidden').waitFor({state:'attached'});
    assert.equal(await back.getAttribute('href'),'https://llp-student.mrjkirby.workers.dev/#games');
    await page.keyboard.press('ArrowUp');await page.keyboard.press('Space');
    await page.waitForTimeout(1650);
    assert.ok(checks>count && sockets>=2,'expiry timer must obtain a fresh LLP lease');
    assert.equal(await page.evaluate(async()=> (await import('/src/transport/index.js')).isMultiplayerConnected()),true);
    assert.equal(await page.evaluate(()=>JSON.stringify(sessionStorage).includes('server-only')),false);
    assert.equal(await page.evaluate(()=>document.cookie.includes('__Host-mosh')),false);
    await page.reload();
    await page.locator('#pilotLoginOverlay.hidden').waitFor({state:'attached'});
    await page.click('#llpExit');
    await page.locator('#llpSignIn').waitFor();
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.equal(legacy,0);
    console.log(path,'PASS login, play, timed renewal, refresh, logout, no Sites requests');
    await page.close();
  }
}finally{await browser.close();tls.close();await app.close();}
