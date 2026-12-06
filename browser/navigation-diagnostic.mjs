import { chromium } from 'playwright-core';
import { frontendProcess } from './frontend-process.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
const directory=path.resolve('../.tmp/milestone5a-final-acceptance/navigation');
await mkdir(directory,{recursive:true});
process.env.BROWSER_EVIDENCE_DIR=directory;
const socket=net.createServer();await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve);});const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
const origin=`http://127.0.0.1:${port}`;
const server=await frontendProcess('admin',port,{API_URL:'http://127.0.0.1:1/api/v1',API_BASE_URL:'http://127.0.0.1:1/api/v1',APP_ORIGIN:origin,SESSION_DIRECTORY:path.join(directory,'sessions'),SESSION_SECRET:'diagnostic-local-session-secret-00000000000000000000000'});
const browser=await chromium.launch({headless:true,channel:'chrome'});
try {
const page=await browser.newPage();const events=[];const start=Date.now();const record=(kind,details)=>events.push({ms:Date.now()-start,kind,...details});
page.on('console',m=>record('console',{type:m.type(),text:m.text()}));page.on('pageerror',e=>record('pageerror',{message:e.message}));
page.on('request',r=>record('request',{url:r.url(),method:r.method()}));page.on('requestfinished',r=>record('requestfinished',{url:r.url()}));page.on('requestfailed',r=>record('requestfailed',{url:r.url(),failure:r.failure()}));page.on('response',r=>record('response',{url:r.url(),status:r.status()}));
page.on('framenavigated',f=>record('navigation',{url:f.url()}));page.on('domcontentloaded',()=>record('domcontentloaded',{}));page.on('load',()=>record('load',{}));
await page.addInitScript(()=>{window.__diagnostic={mutations:[]};new MutationObserver(()=>{window.__diagnostic.mutations.push({time:performance.now(),loginMounted:!!document.querySelector('input[type=email]'),body:document.body?.innerText.slice(0,500)});}).observe(document,{subtree:true,childList:true});});
let failure;
await page.goto(`${origin}/products`,{waitUntil:'commit',timeout:120000});
try{await page.getByRole('button',{name:'Sign in',exact:true}).waitFor({state:'visible',timeout:90000});}catch(e){failure=e.message;}
const snapshot=await page.evaluate(()=>({url:location.href,readyState:document.readyState,loginMounted:!!document.querySelector('input[type=email]'),body:document.body.innerText,diagnostic:window.__diagnostic,react:!!document.querySelector('main')?.[Object.keys(document.querySelector('main')||{}).find(k=>k.startsWith('__reactFiber'))]}));
await writeFile(path.join(directory,'diagnostic.json'),JSON.stringify({failure,snapshot,events},null,2));await writeFile(path.join(directory,'rendered.html'),await page.content());await page.screenshot({path:path.join(directory,'page.png'),fullPage:true});console.log(JSON.stringify({failure,snapshot:{...snapshot,diagnostic:undefined},directory}));
}finally{await browser.close();await server.close();}
