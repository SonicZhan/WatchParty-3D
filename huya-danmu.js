'use strict';
window.createHuyaDanmu = function(stage, {sourceUrl='/api/huya-danmu'}={}) {
  const canvas=document.createElement('canvas');canvas.width=1440;canvas.height=203;
  canvas.dataset.huyaDanmu='1';
  canvas.dataset.enabled='1';
  canvas.style.cssText='position:absolute;top:0;left:0;width:100%;height:25%;opacity:.75;pointer-events:none';
  stage.append(canvas);
  const ctx=canvas.getContext('2d');
  let stream,retry;
  const active=[], laneFree=Array(8).fill(0);
  let closed=false,enabled=true,frame=null,last=0,painted=false;
  function schedule(){if(!closed && frame===null)frame=requestAnimationFrame(draw);}
  function connect(){
    if(closed)return;
    stream=new EventSource(sourceUrl);
    stream.onerror=()=>{stream.close();if(!closed)retry=setTimeout(connect,5000);};
    stream.onmessage=event=>{
    if(!enabled)return;
    try {
      const s=JSON.parse(event.data).content;
      if(typeof s!=='string'||!s.trim())return;
      const now=performance.now(),lane=laneFree.findIndex(t=>t<=now);
      if(lane<0||active.length>=20)return;
      ctx.font='18px sans-serif';
      const content=[...s].slice(0,100).join('');
      const metrics=ctx.measureText(content), width=metrics.width;
      // Rasterize each comment once; animation only moves the cached bitmap.
      const image=document.createElement('canvas');
      const left=Math.ceil(Math.max(2,(metrics.actualBoundingBoxLeft||0)+2));
      const baseline=Math.ceil(Math.max(20,(metrics.actualBoundingBoxAscent||0)+2));
      const descent=Math.ceil(Math.max(6,(metrics.actualBoundingBoxDescent||0)+2));
      image.width=Math.ceil(Math.max(width,metrics.actualBoundingBoxRight||0))+left+2;image.height=baseline+descent;
      const imageCtx=image.getContext('2d');
      imageCtx.font='18px sans-serif';imageCtx.lineWidth=1.5;
      imageCtx.strokeStyle='rgba(0,0,0,.85)';imageCtx.fillStyle='white';
      imageCtx.strokeText(content,left,baseline);imageCtx.fillText(content,left,baseline);
      const speed=(canvas.width+width)/10000;
      laneFree[lane]=now+Math.min(5000,(width+105)/speed);
      active.push({image,left,baseline,lane,start:now,width});
      schedule();
    } catch {}
    };
  }
  connect();
  function draw(now){
    frame=null;
    if(closed)return;
    const step=1000/60;
    if(now-last<step-1){schedule();return;}
    last=now-last>step*2 ? now : last+step;
    if(!active.length && !painted)return;
    ctx.clearRect(0,0,canvas.width,canvas.height);
    canvas.dataset.revision=String((Number(canvas.dataset.revision)||0)+1);
    for(let i=active.length-1;i>=0;i--){
      const d=active[i],elapsed=now-d.start;
      if(elapsed>=10000){active.splice(i,1);continue;}
      const x=canvas.width-(canvas.width+d.width)*elapsed/10000,y=19.5+d.lane*24;
      ctx.drawImage(d.image,Math.round(x)-d.left,Math.round(y)-d.baseline);
    }
    painted=active.length>0;
    if(painted)schedule();
  }
  return {canvas,setEnabled(value){enabled=value;canvas.dataset.enabled=enabled?'1':'0';if(!enabled){active.length=0;laneFree.fill(0);if(frame!==null)cancelAnimationFrame(frame);frame=null;ctx.clearRect(0,0,canvas.width,canvas.height);canvas.dataset.revision=String((Number(canvas.dataset.revision)||0)+1);painted=false;}},
    close(){closed=true;clearTimeout(retry);stream?.close();if(frame!==null)cancelAnimationFrame(frame);canvas.remove();}};
};
