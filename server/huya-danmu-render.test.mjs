import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../huya-danmu.js',import.meta.url),'utf8');
test('danmu uses top quarter, 75 percent opacity, regular weight, 60 Hz updates and no idle redraw',()=>{
  let now=0,raf,stream,clears=0,strokes=0,fills=0,blits=0,scheduled=0;
  const ctx={clearRect(){clears++;},measureText(){return {width:60};},drawImage(){blits++;}};
  const spriteCtx={strokeText(){strokes++;},fillText(){fills++;}};
  const canvas={dataset:{},style:{},getContext(){return ctx;},remove(){}};
  let created=0;
  const window={};
  runInNewContext(source,{window,document:{createElement:()=>created++===0?canvas:{getContext:()=>spriteCtx}},performance:{now:()=>now},
    EventSource:class{constructor(){stream=this;}close(){}},requestAnimationFrame:f=>(raf=f,++scheduled),cancelAnimationFrame(){raf=null;},setTimeout,clearTimeout});
  const danmu=window.createHuyaDanmu({append(){}});
  assert.equal(canvas.width,1440);assert.equal(canvas.height,203);
  assert.match(canvas.style.cssText,/height:25%/);assert.match(canvas.style.cssText,/opacity:\.75/);
  assert.equal(scheduled,0);assert.equal(clears,0);now=1000;
  stream.onmessage({data:JSON.stringify({content:'测试弹幕'})});
  function tick(time){now=time;const next=raf;raf=null;if(next)next(now);}
  const first=clears;for(let i=61;i<=120;i++)tick(i*1000/60);
  assert.ok(clears-first>=58);assert.equal(ctx.font,'18px sans-serif');
  assert.equal(spriteCtx.font,'18px sans-serif');assert.equal(strokes,1);assert.equal(fills,1);assert.ok(blits>=58);
  for(let i=121;i<=720;i++)tick(i*1000/60);
  assert.equal(raf,null,'stops animation after the last comment leaves');
  stream.onmessage({data:JSON.stringify({content:'再次出现'})});assert.ok(raf,'resumes animation on a new comment');
  danmu.setEnabled(false);assert.equal(canvas.dataset.revision, String(clears));
  assert.equal(canvas.dataset.enabled,'0');
  const idle=clears;assert.equal(raf,null);assert.equal(clears,idle);
  danmu.close();
});
