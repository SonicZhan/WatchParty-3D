import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {BilibiliApiClient,LiveWS} from './bili-vendor.mjs';

const room=1883358196;
const api='https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo';
const headers={'User-Agent':'Mozilla/5.0','Referer':`https://live.bilibili.com/${room}`};

export async function resolveBiliAdvent({dataDir,fetcher=fetch}={}) {
  try {
    const session=JSON.parse(await readFile(path.join(dataDir,'bili-auth','session.json'),'utf8')).SESSDATA;
    if(typeof session!=='string'||!session||/[\r\n;]/.test(session))return {state:'unavailable'};
    const url=new URL(api);
    url.search=new URLSearchParams({room_id:String(room),protocol:'1',format:'2',codec:'0',qn:'10000',platform:'web',ptype:'8'});
    const response=await fetcher(url,{headers:{...headers,Cookie:'SESSDATA='+session},redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!response.ok)return {state:'unavailable'};
    const body=await response.json();
    if(body.code!==0||body.data?.live_status!==1)return {state:'unavailable'};
    for(const stream of body.data?.playurl_info?.playurl?.stream||[])for(const format of stream.format||[])for(const codec of format.codec||[]) {
      if(stream.protocol_name!=='http_hls'||format.format_name!=='fmp4'||codec.codec_name!=='avc'||codec.current_qn!==10000)continue;
      for(const line of codec.url_info||[]) {
        const media=new URL(String(line.host)+String(codec.base_url)+String(line.extra));
        if(media.protocol!=='https:'||!media.hostname.endsWith('.bilivideo.com')||media.username||media.password||!media.pathname.endsWith('.m3u8'))continue;
        return {state:'live',url:media.href};
      }
    }
  } catch { /* Never disclose credentials, URLs, or upstream errors. */ }
  return {state:'unavailable'};
}

export function createBiliDanmu({makeClient=()=>new BilibiliApiClient({fetch:(url,options={})=>fetch(url,{...options,signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000)})}),makeSocket=(room,options)=>new LiveWS(room,options)}={}) {
  const clients=new Set();let socket,retry,idle,connecting=false,generation=0;
  function stop(){generation++;clearTimeout(retry);socket?.close();socket=null;connecting=false;}
  async function connect(){
    if(socket||connecting||!clients.size)return;
    connecting=true;const current=++generation;
    try {
      const client=makeClient();const fingerprint=await client.xapiSpi();
      client.cookies.set('buvid3',fingerprint.data.b_3);
      const info=(await client.xliveGetDanmuInfo({id:room})).data;
      if(current!==generation||!clients.size)return;
      const live=socket=makeSocket(room,{key:info.token,buvid:fingerprint.data.b_3});
      live.addEventListener('DANMU_MSG',({data})=>{
        const content=typeof data?.info?.[1]==='string'?data.info[1].replace(/[\p{Cc}\p{Cf}]/gu,' ').trim():'';
        if(!content||[...content].length>150)return;
        const chunk=`data: ${JSON.stringify({content})}\n\n`;
        for(const res of clients)if(!res.destroyed&&res.writableLength<65536)res.write(chunk);
      });
      live.addEventListener('error',()=>{});
      live.addEventListener('close',()=>{if(socket!==live)return;socket=null;if(clients.size)retry=setTimeout(connect,5000);});
    } catch {if(current===generation&&clients.size)retry=setTimeout(connect,10000);}
    finally{if(current===generation)connecting=false;}
  }
  function route(req,res){
    if(clients.size>=48){res.writeHead(503);return res.end();}
    clearTimeout(idle);res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'});
    res.write(': connected\n\n');clients.add(res);void connect();
    const ping=setInterval(()=>{if(!res.destroyed)res.write(': ping\n\n');},15000);
    req.on('close',()=>{clearInterval(ping);clients.delete(res);if(!clients.size)idle=setTimeout(stop,15000);});
  }
  return {route,close(){clearTimeout(idle);stop();for(const res of clients)res.end();clients.clear();}};
}
