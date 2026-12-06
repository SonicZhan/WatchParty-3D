(() => {
  'use strict';
  const stage=document.getElementById('stage'), panel=document.getElementById('room-chat');
  stage.tabIndex=-1;
  const input=document.getElementById('room-chat-input'), form=document.getElementById('room-chat-form');
  const log=document.getElementById('room-chat-messages'), status=document.getElementById('room-chat-status');
  const canvas=document.createElement('canvas'); canvas.width=1440; canvas.height=203;
  canvas.id='room-chat-danmu'; canvas.setAttribute('aria-hidden','true'); document.getElementById('broadcast-layer').append(canvas);
  const ctx=canvas.getContext('2d'), active=[], lanes=[0,0,0,0]; let frame=null, revision=0, lastSent='', independent=false;
  const PEEK_MS=30000;
  let inputOpen=false, peekTimer=null;
  window.cinemaRoomDanmu={canvas,advance,get revision(){return revision;},get active(){return active.length>0;}};

  function syncPanel() {
    const peeking=!inputOpen && peekTimer!==null;
    panel.hidden=!inputOpen && !peeking;
    panel.classList.toggle('peek',peeking);
    form.hidden=!inputOpen;
    status.hidden=!inputOpen;
    if(!panel.hidden) log.scrollTop=log.scrollHeight;
  }
  function clearPeek() {
    if(peekTimer!==null) {clearTimeout(peekTimer);peekTimer=null;}
  }
  function startPeek() {
    clearPeek();
    peekTimer=setTimeout(()=>{peekTimer=null;syncPanel();},PEEK_MS);
    syncPanel();
  }

  function line(item) {
    if (!item || typeof item.text!=='string' || typeof item.sender!=='string') return;
    const row=document.createElement('div'), time=document.createElement('time'), name=document.createElement('span');
    const date=new Date(item.time); time.textContent=Number.isFinite(date.getTime()) ? '['+date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})+'] ' : '';
    name.className='room-chat-name'; name.textContent=item.sender+': ';
    row.append(time,name,document.createTextNode(item.text)); log.append(row);
    while(log.children.length>60) log.firstElementChild.remove();
    log.scrollTop=log.scrollHeight;
  }
  function message(item) {
    line(item);
    if (!item || typeof item.text!=='string' || typeof item.sender!=='string') return;
    startPeek();
    const now=performance.now(), lane=lanes.findIndex(until=>until<=now);
    if(lane<0 || active.length>=12) return;
    ctx.font='26px system-ui, sans-serif';
    const text=[...item.text].slice(0,100).join('');
    const width=Math.min(900,Math.ceil(ctx.measureText(text).width)+76);
    lanes[lane]=now+Math.max(1300,width/160*1000);
    active.push({text,name:item.sender,color:/^#[0-9a-f]{6}$/i.test(item.color)?item.color:'#7d838c',width,lane,at:now});
    scheduleIndependent();
  }
  function scheduleIndependent() {
    if(frame===null && active.length && independent) frame=requestAnimationFrame(drawIndependent);
  }
  function drawIndependent(now) {
    frame=null;
    if(!independent) return;
    draw(now);
    scheduleIndependent();
  }
  function advance(now,independentDisplay) {
    independent=independentDisplay;
    if(independent) {scheduleIndependent();return;}
    if(frame!==null) {cancelAnimationFrame(frame);frame=null;}
    if(active.length) draw(now);
  }
  function draw(now) {
    ctx.clearRect(0,0,canvas.width,canvas.height);
    for(let i=active.length-1;i>=0;i--) {
      const d=active[i], x=canvas.width-(canvas.width+d.width)*(now-d.at)/11000, y=8+d.lane*48;
      if(x+d.width<0) {active.splice(i,1);continue;}
      ctx.fillStyle='rgba(20,21,25,.82)';ctx.beginPath();ctx.roundRect(x,y,d.width,38,19);ctx.fill();
      ctx.strokeStyle='rgba(200,168,137,.45)';ctx.lineWidth=1;ctx.stroke();
      ctx.fillStyle=d.color;ctx.beginPath();ctx.arc(x+19,y+19,16,0,Math.PI*2);ctx.fill();
      ctx.fillStyle='#eee9e0';ctx.font='16px system-ui, sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillText([...d.name][0] || '•',x+19,y+20,26);
      ctx.textAlign='left';ctx.font='26px system-ui, sans-serif';ctx.fillText(d.text,x+43,y+20,d.width-53);
    }
    revision++;
    if(independent) window.dispatchEvent(new Event('cinema-chat-danmu-paint'));
  }
  function toggle(open, {keepPeek=false}={}) {
    if(inputOpen===open) {
      if(!open && !keepPeek) {clearPeek();syncPanel();}
      return;
    }
    inputOpen=open;
    if(open) {
      status.textContent='';
      syncPanel();
      window.dispatchEvent(new CustomEvent('cinemachatopen',{detail:{open:true}}));
      input.focus({preventScroll:true});
      log.scrollTop=log.scrollHeight;
    } else {
      if(keepPeek) startPeek();
      else {clearPeek();syncPanel();}
      window.dispatchEvent(new CustomEvent('cinemachatopen',{detail:{open:false}}));
      (stage.classList.contains('focused') ? stage : document.getElementById('game')).focus({preventScroll:true});
    }
  }
  function onKey(event) {
    if(event.isComposing || event.keyCode===229) return;
    if(inputOpen && event.key==='Escape') {event.preventDefault();event.stopImmediatePropagation();toggle(false);return;}
    if(inputOpen && event.key==='Enter' && event.target!==input && !event.target.closest?.('input, textarea, select, [contenteditable="true"]')) {
      event.preventDefault();event.stopImmediatePropagation();input.focus({preventScroll:true});return;
    }
    if(!inputOpen && event.key==='Enter' && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey &&
      !document.querySelector('dialog[open]') && (!event.target.closest?.('input, textarea, select, button, [contenteditable="true"]') || event.target.matches?.('#watch-toggle, #watch-exit-hint'))) {
      event.preventDefault();event.stopImmediatePropagation();toggle(true);
    }
  }
  window.addEventListener('keydown',onKey,true);
  document.addEventListener('fullscreenchange',()=>{
    if(document.fullscreenElement===stage && stage.classList.contains('focused') && !inputOpen) stage.focus({preventScroll:true});
  });
  const boundFrames=new WeakSet();
  function bindFrame() {
    try {
      const doc=document.getElementById('huya-frame')?.contentDocument;
      if(doc && !boundFrames.has(doc)) {boundFrames.add(doc);doc.addEventListener('keydown',onKey,true);}
    } catch { /* A third-party player may not permit access to its document. */ }
  }
  document.getElementById('huya-frame')?.addEventListener('load',bindFrame);
  bindFrame();
  let composing=false;
  function limitInput() {
    const text=input.value, limited=[...text].slice(0,30).join('');
    if(text===limited)return;
    const start=input.selectionStart, end=input.selectionEnd;
    input.value=limited;
    if(start!==null && end!==null) input.setSelectionRange(Math.min(start,limited.length),Math.min(end,limited.length));
  }
  input.addEventListener('compositionstart',()=>{composing=true;});
  input.addEventListener('compositionend',()=>{composing=false;limitInput();});
  input.addEventListener('input',event=>{if(!composing && !event.isComposing)limitInput();});
  form.addEventListener('submit',event=>{
    event.preventDefault(); if(composing || event.isComposing) return;
    const value=[...input.value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim()].slice(0,30).join(''); if(!value) {toggle(false);return;}
    const sent=window.dispatchEvent(new CustomEvent('cinema-chat-send',{detail:value,cancelable:true}));
    if(!sent) {status.textContent='加入房间后可发送消息';return;}
    lastSent=value;
    input.value='';toggle(false,{keepPeek:true});
  });
  window.addEventListener('cinema-chat-history',event=>{log.replaceChildren();for(const item of event.detail || [])line(item);});
  window.addEventListener('cinema-chat-message',event=>message(event.detail));
  window.addEventListener('cinema-chat-rejected',event=>{toggle(true);if(!input.value)input.value=lastSent;status.textContent=event.detail || '消息未发送';});
  syncPanel();
})();
