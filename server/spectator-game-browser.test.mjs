import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const delay=ms=>new Promise(r=>setTimeout(r,ms));
const require=createRequire(import.meta.url);
const executable=process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
let playwright;
try {
  const paths=[process.cwd(),process.env.CODEX_MCP_NODE_PATH].filter(Boolean);
  playwright=require(require.resolve('playwright',{paths}));
} catch {}

// Observe the actual articulated rigs, including the second client's peer rig.
const observeAvatars = `
  const makeAvatar=window.createAvatar;
  window.observedAvatars=[];
  window.createAvatar=(...args)=>{
    const avatar=makeAvatar(...args), apply=avatar.pose;
    const observation={avatar};
    observedAvatars.push(observation);
    avatar.pose=(state,dt)=>{
      apply(state,dt);
      const {item,raised}=state;
      const mesh=item && avatar.root.getObjectByName('spectator-'+item);
      observation.latest={item,raised,mesh:!!mesh};
    };
    return avatar;
  };
`;
const placement = `
  window.gameProbe={
    online:()=>room.online,
    first:()=>view==='first',
    painted(index,item){
      const image=observedAvatars[index].avatar.root.getObjectByName('spectator-'+item).children[0].material[4].map.image;
      const g=image.getContext('2d');
      const badge=item==='lightboard', bytes=badge ? g.getImageData(20,54,102,110).data : g.getImageData(120,10,270,202).data;
      let count=0;
      for(let i=0;i<bytes.length;i+=4){
        if(badge ? bytes[i+1]>bytes[i]+45 && bytes[i+1]>bytes[i+2]+25 : bytes[i]<170 && bytes[i+1]<95 && bytes[i+2]<115)count++;
      }
      return count>25;
    },
    photograph(){renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);renderer.render(scene,camera);},
    colors(index){
      const image=observedAvatars[index].avatar.root.getObjectByName('spectator-artboard').children[0].material[4].map.image;
      const g=image.getContext('2d');
      return [[160,55],[350,168]].map(([x,y])=>Array.from(g.getImageData(x,y,1,1).data).slice(0,3)).flat();
    },
    texture(index,item){
      const mesh=observedAvatars[index]?.avatar.root.getObjectByName('spectator-'+item)?.children[0];
      const image=mesh?.material?.[4]?.map?.image;
      if(!image)return '';
      const bytes=image.getContext('2d').getImageData(0,0,image.width,image.height).data;
      let hash=2166136261;
      for(const byte of bytes)hash=Math.imul(hash^byte,16777619);
      return hash;
    },
    place(offset) {
      const p=plan.bounds;
      // Choose a flat empty aisle with space left beyond both spectators.
      for(let z=p.minZ+1;z<p.maxZ-2;z+=.5)for(let x=p.minX+1;x<p.maxX-1;x+=.5){
        if(![0,.5,1,1.5,2].every(d=>layout.isOpen(x,z+d)&&Math.abs(floorHeight(x,z+d)-floorHeight(x,z))<.01))continue;
        pos.set(x,z+offset);
        phase='free'; seat=null; sitBlend=crouch=jumpHeight=0; motion.reset();
        changeCamera('first');yaw=aimYaw=firstYaw=offset ? Math.PI : 0;firstPitch=0;
        return [x,z+offset];
      }
      throw Error('No open aisle');
    }
  };
`;

test('two clients equip, wave and edit boards after migrating a legacy inventory',{timeout:150000},async t=>{
  if(!playwright || !existsSync(executable))return t.skip('Requires Playwright and CHROME_BIN');
  const tmp=await mkdtemp(path.join(tmpdir(),'guansai-prop-room-'));
  t.after(()=>rm(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:150}));
  const socket=createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');
  const port=socket.address().port;await new Promise(r=>socket.close(r));
  const origin='http://127.0.0.1:'+port, id='76124903', password='local-only-test';
  const server=spawn(process.execPath,[fileURLToPath(new URL('room.mjs',import.meta.url))],{
    env:{...process.env,ROOM_PORT:String(port),ROOM_ID:id,ROOM_DATA_DIR:tmp,ROOM_PASSWORD:password,ROOM_PUBLIC_URL:''},
    windowsHide:true,stdio:['ignore','pipe','inherit']
  });
  t.after(async()=>{if(server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}});
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('Test room startup failed');})]);
  const browser=await playwright.chromium.launch({executablePath:executable,args:[
    '--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-networking',
    '--disable-renderer-backgrounding','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows'
  ]});
  t.after(()=>browser.close());
  async function join(name){
    const ctx=await browser.newContext({viewport:{width:890,height:620}});
    await ctx.route('**/*',async route=>{
      const u=new URL(route.request().url());
      if(u.protocol.startsWith('http') && u.origin!==origin)return route.abort();
      if(!['game.js','avatar.js'].includes(u.pathname.split('/').pop()))return route.continue();
      const response=await route.fetch();
      let body=await response.text();
      if(u.pathname.endsWith('avatar.js'))body+=observeAvatars;
      else body=body.replace('Math.min(scale, maxBufferSide','Math.min(.45, scale, maxBufferSide')
        .replace('window.cinemaSettings.subscribe(applyFrameSettings);',placement+'\nwindow.cinemaSettings.subscribe(applyFrameSettings);');
      await route.fulfill({response,body});
    });
    await ctx.addInitScript(()=>{
      localStorage.setItem('cinema-inventory:local',JSON.stringify({items:{1:'lightboard',2:'artboard',3:'sword',16:'red-hat'},ticketSlot:0}));
    });
    const page=await ctx.newPage(), errors=[];
    page.designFrames=[];
    page.on('websocket',ws=>{
      for(const event of ['framesent','framereceived'])ws.on(event,({payload})=>{
        if(typeof payload!=='string' || !payload.startsWith('{'))return;
        const m=JSON.parse(payload);
        if(m.type==='prop-design')page.designFrames.push([event,m.design.art.length,createHash('sha256').update(m.design.art).digest('hex')]);
      });
    });
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin+'/r/'+id+'/',{waitUntil:'domcontentloaded'});
    try { await page.waitForFunction(()=>!!window.gameProbe,{},{timeout:20000}); }
    catch(e){throw Error('Missing game probe: '+errors.join(' | ')+' '+await page.locator('#failure').textContent());}
    assert.deepEqual(await page.evaluate(()=>{
      const {items,ticketSlot}=JSON.parse(localStorage.getItem('cinema-inventory:local'));
      return {boards:[items[1],items[2]],empty:items[3]===undefined,hat:items[16],ticketSlot};
    }),{boards:['lightboard','artboard'],empty:true,hat:'red-hat',ticketSlot:0});
    await page.locator('#room-dialog[open]').waitFor();
    await page.fill('#room-name-input',name);
    await page.fill('#room-password',password);
    await page.selectOption('#room-team','NAVI');
    await page.click('#join-room');
    await page.waitForFunction(()=>{
      const skip=document.getElementById('room-skip-mic');if(!skip.hidden)skip.click();
      return gameProbe.online();
    },{},{timeout:18000,polling:150}).catch(async e=>{
      throw Error(name+' admission: '+await page.locator('#room-message').textContent()+' '+errors.join(',')+' '+e.message);
    });
    return page;
  }
  const [a,b]=await Promise.all([join('Player A'),join('Player B')]);
  const [startA,startB]=await Promise.all([a.evaluate(()=>gameProbe.place(0)),b.evaluate(()=>gameProbe.place(.7))]);
  assert.ok(Math.abs(startA[1]+.7-startB[1])<.001);
  assert.ok(await a.evaluate(()=>gameProbe.first()),'first-person camera selected');
  async function state(page,local,item,raised){
    const i=local?0:1;
    await page.waitForFunction(([i,item,raised])=>{
      const o=observedAvatars[i];
      return o?.latest?.item===item && o.latest.mesh && o.avatar.root.visible && o.latest.raised===raised;
    },[i,item,raised],{timeout:9000});
  }
  for(const [slot,item] of [['2','lightboard'],['3','artboard']]){
    await a.keyboard.press(slot);
    await Promise.all([state(a,true,item,false),state(b,false,item,false)]);
    await a.mouse.move(445,303);
    assert.equal(await a.evaluate(()=>document.elementFromPoint(445,303).id),'game');
    await a.mouse.down();
    await Promise.all([state(a,true,item,true),state(b,false,item,true)]);
    await a.mouse.up();
    await state(b,false,item,false);
    const previous=await b.evaluate(item=>gameProbe.texture(1,item),item);
    await a.mouse.click(445,303,{button:'right'});
    await a.locator('#spectator-prop-dialog[open]').waitFor();
    if(item==='lightboard')await a.selectOption('#spectator-team','Falcons');
    else {
      const canvas=a.locator('#spectator-art-canvas'), box=await canvas.boundingBox();
      await a.mouse.move(box.x+30,box.y+40);await a.mouse.down();
      await a.mouse.move(box.x+80,box.y+65,{steps:5});await a.mouse.up();
    }
    await a.locator('#spectator-prop-form [type=submit]').click();
    await a.locator('#spectator-prop-dialog[open]').waitFor({state:'hidden'});
    await b.waitForFunction(([item,previous])=>gameProbe.texture(1,item)!==previous,[item,previous]);
    await Promise.all([a,b].map((p,i)=>p.waitForFunction(([i,item])=>gameProbe.painted(i,item),[i,item],{timeout:10000})));
    const checksum=await a.evaluate(item=>gameProbe.texture(0,item),item);
    if(item==='lightboard' && process.env.CINEMA_PROP_SCREENSHOT){
      await b.keyboard.press('5');
      await b.evaluate(()=>gameProbe.place(1.55));
      await a.mouse.move(445,303);await a.mouse.down();await state(b,false,item,true);
      await delay(480);
      await b.evaluate(()=>gameProbe.photograph());
      await b.screenshot({path:process.env.CINEMA_PROP_SCREENSHOT});
      await a.mouse.up();await b.evaluate(()=>gameProbe.place(.7));
    }
    if(item==='artboard'){
      const image=await a.evaluate(()=>{
        const c=document.createElement('canvas');c.width=1600;c.height=1200;
        const g=c.getContext('2d'), grad=g.createLinearGradient(0,0,1600,1200);
        grad.addColorStop(0,'#ff963f');grad.addColorStop(1,'#184b9a');g.fillStyle=grad;g.fillRect(0,0,1600,1200);
        g.fillStyle='white';g.font='bold 280px sans-serif';g.fillText('GO!',450,740);
        return c.toDataURL('image/png').split(',')[1];
      });
      await a.mouse.click(445,303,{button:'right'});
      await a.locator('#spectator-art-file').setInputFiles({name:'support-1600x1200.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')});
      await a.waitForFunction(()=>document.getElementById('spectator-prop-status').textContent.includes('已导入'));
      await a.locator('#spectator-prop-form [type=submit]').click();
      const saved=await a.evaluate(async()=>{
        const src=cinemaPropEditor.getDesign().art,img=new Image();img.src=src;await img.decode();
        const c=document.createElement('canvas');c.width=512;c.height=224;
        const g=c.getContext('2d'),k=Math.min(494/img.width,206/img.height);
        g.drawImage(img,(512-img.width*k)/2,(224-img.height*k)/2,img.width*k,img.height*k);
        const colors=[[160,55],[350,168]].flatMap(([x,y])=>Array.from(g.getImageData(x,y,1,1).data).slice(0,3));
        return {width:img.naturalWidth,height:img.naturalHeight,length:src.length,jpeg:src.startsWith('data:image/jpeg;base64,'),colors};
      });
      assert.ok(saved.jpeg && saved.width<=512 && saved.height<=384 && saved.length<=24000);
      await a.waitForFunction(previous=>gameProbe.texture(0,'artboard')!==previous,checksum);
      assert.ok(saved.colors[0]-saved.colors[3]>50,'orange-to-blue source image');
      for(const [i,page] of [a,b].entries()) {
        await page.waitForFunction(([i,colors])=>gameProbe.colors(i).every((v,j)=>Math.abs(v-colors[j])<=3),[i,saved.colors],{timeout:10000})
          .catch(async e=>{throw Error(JSON.stringify({saved,i,actual:await page.evaluate(i=>gameProbe.colors(i),i)})+' '+e.message);});
      }
      const tx=a.designFrames.findLast(([event,len])=>event==='framesent' && len===saved.length);
      const rx=b.designFrames.findLast(([event,len])=>event==='framereceived' && len===saved.length);
      assert.equal(tx[2],rx[2],'canonical image bytes reach the other spectator unchanged');
      t.diagnostic(JSON.stringify({upload:saved,sourceBytes:Buffer.from(image,'base64').length,receivedSHA256:rx[2]}));
    }
  }
  await a.keyboard.press('4');
  assert.equal(await a.evaluate(()=>window.ticketInventory.heldItem()),'');
});
