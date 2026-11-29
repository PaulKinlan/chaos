// Admin HTML templates for /admin and /admin/login.

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function adminLoginHtml(errorMsg?: string): string {
  const errorDiv = errorMsg
    ? `<div class="error" role="alert">${escapeHtml(errorMsg)}</div>`
    : "";
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Login | CHAOS Relay Admin</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:system-ui,sans-serif;background:#0f1117;color:#e1e4e8;display:flex;align-items:center;justify-content:center;min-height:100vh}
  main{width:100%;display:flex;justify-content:center}
  .card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:32px;width:100%;max-width:360px}
  h1{font-size:18px;margin-bottom:16px;color:#f0f3f6}
  label{display:block;font-size:12px;color:#8b949e;margin-bottom:6px}
  input{width:100%;padding:8px 12px;background:#0d1117;border:1px solid #30363d;border-radius:6px;color:#e1e4e8;font-size:14px;margin-bottom:12px}
  input:focus-visible{outline:2px solid #58a6ff;outline-offset:1px;border-color:#58a6ff}
  button{width:100%;padding:8px 12px;background:#238636;border:none;border-radius:6px;color:#fff;font-size:14px;cursor:pointer;font-weight:500}
  button:hover{background:#2ea043}
  button:focus-visible{outline:2px solid #58a6ff;outline-offset:2px}
  .error{color:#f85149;font-size:12px;margin-bottom:8px}
</style></head><body>
<main>
  <div class="card">
    <h1>CHAOS Relay Admin</h1>
    ${errorDiv}
    <form method="POST" action="/admin/login">
      <label for="admin-password">Admin password</label>
      <input id="admin-password" type="password" name="password" autocomplete="current-password" autofocus required>
      <button type="submit">Log in</button>
    </form>
  </div>
</main>
</body></html>`;
}

export const ADMIN_DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dashboard | CHAOS Relay Admin</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  .visually-hidden:where(:not(:focus-within,:active)){position:absolute!important;clip-path:inset(50%)!important;overflow:hidden!important;width:1px!important;height:1px!important;margin:-1px!important;padding:0!important;border:0!important;white-space:nowrap!important}
  :where(a:any-link,button,input,select,[tabindex]):focus-visible{outline:2px solid #58a6ff;outline-offset:2px}
  body{font-family:system-ui,sans-serif;background:#0f1117;color:#e1e4e8;padding:24px;max-width:1200px;margin:0 auto}
  h1{font-size:20px;margin-bottom:4px}
  .subtitle{color:#8b949e;font-size:13px;margin-bottom:24px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px;margin-bottom:24px}
  .stat{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:16px}
  .stat-value{font-size:24px;font-weight:600;color:#f0f3f6}
  .stat-label{font-size:11px;color:#8b949e;margin-top:4px;text-transform:uppercase;letter-spacing:0.5px}
  .stat-ok{color:#3fb950}.stat-warn{color:#d29922}.stat-err{color:#f85149}
  h2{font-size:16px;margin:24px 0 12px;color:#f0f3f6;display:flex;align-items:center;gap:12px}
  .card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:16px;margin-bottom:12px}
  .card-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}
  .card-title{font-size:14px;font-weight:600;color:#f0f3f6}
  table{width:100%;border-collapse:collapse;font-size:12px}
  th{text-align:left;padding:6px 10px;border-bottom:1px solid #30363d;color:#8b949e;font-weight:500;font-size:11px;text-transform:uppercase;letter-spacing:0.3px}
  td{padding:6px 10px;border-bottom:1px solid #21262d;vertical-align:top}
  .badge{display:inline-block;padding:2px 6px;border-radius:4px;font-size:10px;font-weight:500;margin-right:4px}
  .badge-telegram{background:#2b5278;color:#7bc8f6}
  .badge-webhook{background:#2d3a2d;color:#7ee787}
  .badge-discord{background:#3b3f8a;color:#9ba3f5}
  .badge-email{background:#3a2d2d;color:#f5b79b}
  .badge-in{background:#1f3a1f;color:#7ee787}
  .badge-out{background:#3a1f1f;color:#f0883e}
  .badge-paired{background:#1a3a1a;color:#3fb950}
  .badge-pending{background:#3a3a1a;color:#d29922}
  .channel-detail{font-size:11px;color:#8b949e;margin-top:2px}
  .topbar{display:flex;justify-content:space-between;align-items:center;margin-bottom:24px}
  .btn{background:none;border:1px solid #30363d;border-radius:6px;color:#8b949e;padding:4px 12px;cursor:pointer;font-size:12px}
  .btn:hover{color:#f0f3f6;border-color:#8b949e}
  .btn-primary{color:#58a6ff;border-color:#58a6ff}
  .btn-primary:hover{background:#58a6ff22}
  .btn-danger{color:#f85149;border-color:#f85149}
  .btn-danger:hover{background:#f8514922}
  .btn-sm{padding:2px 8px;font-size:10px}
  #status{font-size:11px;color:#8b949e}
  .msg-content{max-width:400px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:monospace;font-size:11px}
  .ts{font-size:11px;color:#8b949e;font-family:monospace}
  code{background:#21262d;padding:1px 4px;border-radius:3px;font-size:11px}
  .search-box{background:#0d1117;border:1px solid #30363d;border-radius:6px;color:#e1e4e8;padding:6px 12px;font-size:13px;width:260px}
  .search-box:focus{border-color:#58a6ff}
  .search-box:focus-visible{outline:2px solid #58a6ff;outline-offset:2px;border-color:#58a6ff}
  .search-box::placeholder{color:#484f58}
  .pager{display:flex;align-items:center;gap:8px;margin-top:12px;font-size:12px;color:#8b949e}
  .pager-info{flex:1}
  dialog{background:#161b22;color:#e1e4e8;border:1px solid #30363d;border-radius:12px;padding:0;max-width:800px;width:90vw;max-height:85vh;overflow:hidden;position:fixed;inset:0;margin:auto}
  dialog::backdrop{background:rgba(0,0,0,0.6)}
  #confirm-dialog{max-width:420px}
  .dialog-header{display:flex;justify-content:space-between;align-items:center;padding:16px 20px;border-bottom:1px solid #30363d}
  .dialog-header h2{font-size:15px;color:#f0f3f6;margin:0}
  .dialog-body{padding:20px;overflow-y:auto;max-height:calc(85vh - 60px)}
  .dialog-close{background:none;border:none;color:#8b949e;cursor:pointer;font-size:18px;padding:4px 8px;border-radius:4px}
  .dialog-close:hover{color:#f0f3f6;background:#21262d}
  .msg-row{padding:10px 0;border-bottom:1px solid #21262d;font-size:12px}
  .msg-row:last-child{border-bottom:none}
  .msg-meta{display:flex;gap:8px;align-items:center;margin-bottom:4px}
  .msg-body{font-family:monospace;font-size:11px;color:#c9d1d9;white-space:pre-wrap;word-break:break-word;max-height:200px;overflow-y:auto;background:#0d1117;padding:8px;border-radius:4px;margin-top:6px}
  .empty{color:#8b949e;text-align:center;padding:24px;font-size:13px}
  .section-controls{display:flex;align-items:center;gap:8px}
</style></head><body>
<header class="topbar">
  <div><h1>CHAOS Relay Admin</h1><div class="subtitle">Server dashboard — auto-refreshes every 10s</div></div>
  <div>
    <span id="status" role="status" aria-live="polite"></span>
    <button class="btn btn-primary" type="button" onclick="load()" style="margin-right:4px">Refresh</button>
    <form action="/admin/logout" method="POST" style="display:inline"><button class="btn" type="submit">Logout</button></form>
  </div>
</header>
<main>
<div class="grid" id="stats"></div>

<h2>Sessions &amp; Channels <search class="section-controls"><label class="visually-hidden" for="session-search">Filter sessions</label><input type="search" class="search-box" id="session-search" placeholder="Filter sessions..." oninput="filterSessions()"></search></h2>
<div id="sessions"></div>
<div class="pager" id="session-pager"></div>

<h2>Recent Messages <search class="section-controls"><label class="visually-hidden" for="msg-search">Filter messages</label><input type="search" class="search-box" id="msg-search" placeholder="Filter messages..." oninput="filterMessages()"></search></h2>
<table><thead><tr><th scope="col">Time</th><th scope="col">Dir</th><th scope="col">From</th><th scope="col">Channel</th><th scope="col">User</th><th scope="col">Content</th></tr></thead><tbody id="messages"></tbody></table>
<div class="pager" id="msg-pager"></div>

<h2>KV Browser</h2>
<div style="display:flex;gap:8px;margin-bottom:12px;align-items:center;">
  <label class="visually-hidden" for="kv-prefix">Key prefix</label>
  <select id="kv-prefix" class="search-box" style="width:180px;">
    <option value="">Loading prefixes...</option>
  </select>
  <label class="visually-hidden" for="kv-limit">Maximum entries</label>
  <input type="number" id="kv-limit" value="50" min="1" max="200" style="width:70px;padding:6px;background:#0d1117;border:1px solid #30363d;border-radius:6px;color:#e1e4e8;font-size:13px;">
  <button class="btn btn-primary" type="button" onclick="browseKv()">Browse</button>
  <span id="kv-status" role="status" aria-live="polite" style="font-size:11px;color:#8b949e;"></span>
</div>
<div id="kv-results" style="max-height:400px;overflow-y:auto;">
  <table><thead><tr><th scope="col">Key</th><th scope="col">Value</th></tr></thead><tbody id="kv-entries"></tbody></table>
</div>
</main>

<dialog id="session-dialog" closedby="any" aria-labelledby="dialog-title">
  <div class="dialog-header">
    <h2 id="dialog-title">Session Messages</h2>
    <button class="dialog-close" type="button" aria-label="Close dialog" onclick="document.getElementById('session-dialog').close()">&times;</button>
  </div>
  <div class="dialog-body" id="dialog-body"></div>
</dialog>

<dialog id="confirm-dialog" closedby="any" aria-labelledby="confirm-title">
  <div class="dialog-header">
    <h2 id="confirm-title">Confirm</h2>
    <button class="dialog-close" type="button" aria-label="Close dialog" onclick="document.getElementById('confirm-dialog').close()">&times;</button>
  </div>
  <div class="dialog-body">
    <p id="confirm-message" style="margin:0 0 20px"></p>
    <div style="display:flex;gap:8px;justify-content:flex-end">
      <button type="button" class="btn btn-sm" id="confirm-cancel">Cancel</button>
      <button type="button" class="btn btn-sm" id="confirm-ok">OK</button>
    </div>
  </div>
</dialog>

<script>
const PAGE_SIZE = 10;
const MSG_PAGE_SIZE = 20;
let allSessions = [];
let allMessages = [];
let sessionPage = 0;
let msgPage = 0;
let sessionFilter = '';
let msgFilter = '';

function esc(s){if(s==null)return'';const d=document.createElement('div');d.textContent=String(s);return d.innerHTML}
function ago(ts){const s=Math.floor((Date.now()-new Date(ts).getTime())/1000);if(s<60)return s+'s ago';if(s<3600)return Math.floor(s/60)+'m ago';if(s<86400)return Math.floor(s/3600)+'h ago';return Math.floor(s/86400)+'d ago'}

function modal({message,okLabel='OK',danger=false,showCancel=true}){
  return new Promise(resolve=>{
    const dlg=document.getElementById('confirm-dialog');
    document.getElementById('confirm-message').textContent=message;
    const ok=document.getElementById('confirm-ok');
    const cancel=document.getElementById('confirm-cancel');
    ok.textContent=okLabel;
    ok.classList.toggle('btn-danger',danger);
    cancel.style.display=showCancel?'':'none';
    let done=false;
    const finish=v=>{if(done)return;done=true;ok.removeEventListener('click',onOk);cancel.removeEventListener('click',onCancel);dlg.removeEventListener('close',onClose);if(dlg.open)dlg.close();resolve(v)};
    const onOk=()=>finish(true);
    const onCancel=()=>finish(false);
    const onClose=()=>finish(false);
    ok.addEventListener('click',onOk);
    cancel.addEventListener('click',onCancel);
    dlg.addEventListener('close',onClose);
    dlg.showModal();
    (showCancel?cancel:ok).focus();
  });
}
function fmtTime(ts){return new Date(ts).toLocaleString()}

function matchSession(s,q){
  if(!q)return true;
  q=q.toLowerCase();
  if(s.userId.toLowerCase().includes(q))return true;
  for(const ch of s.channels){
    if(ch.type.includes(q))return true;
    if(ch.id.toLowerCase().includes(q))return true;
    if((ch.botUsername||'').toLowerCase().includes(q))return true;
    if((ch.inboundAddress||'').toLowerCase().includes(q))return true;
  }
  return false;
}

function matchMessage(m,q){
  if(!q)return true;
  q=q.toLowerCase();
  return m.from.toLowerCase().includes(q)||m.channelType.toLowerCase().includes(q)||
    m.channelId.toLowerCase().includes(q)||m.userId.toLowerCase().includes(q)||
    m.content.toLowerCase().includes(q)||m.direction.toLowerCase().includes(q);
}

function renderSessions(){
  const filtered=allSessions.filter(s=>matchSession(s,sessionFilter));
  const total=filtered.length;
  const pages=Math.max(1,Math.ceil(total/PAGE_SIZE));
  sessionPage=Math.min(sessionPage,pages-1);
  const start=sessionPage*PAGE_SIZE;
  const page=filtered.slice(start,start+PAGE_SIZE);

  const sc=document.getElementById('sessions');
  if(page.length===0){
    sc.innerHTML='<div class="empty">No sessions'+(sessionFilter?' matching "'+esc(sessionFilter)+'"':'')+'</div>';
  } else {
    sc.innerHTML=page.map(s=>{
      const wsStatus=s.wsConnections>0?'<span class="stat-ok">'+s.wsConnections+' connected</span>':'<span style="color:#8b949e">disconnected</span>';
      const channels=s.channels.length===0?'<div style="color:#8b949e;font-size:12px;padding:4px 0">No channels</div>':
        s.channels.map(ch=>{
          let detail='<code>'+esc(ch.id.slice(0,12))+'</code>';
          if(ch.type==='telegram'){
            detail+=' @'+esc(ch.botUsername||'?');
            if(ch.hasPairingCode)detail+=' <span class="badge badge-pending">awaiting pairing</span>';
            else if(ch.allowedUsers&&ch.allowedUsers.length>0)detail+=' <span class="badge badge-paired">'+ch.allowedUsers.length+' user(s)</span>';
            else detail+=' <span class="badge badge-pending">open</span>';
          }else if(ch.type==='email'){
            detail+=' '+esc(ch.inboundAddress||'');
            detail+=' '+(ch.verified?'<span class="badge badge-paired">verified</span>':'<span class="badge badge-pending">unverified</span>');
            if(ch.allowedSenders&&ch.allowedSenders.length>0)detail+=' <span class="badge badge-paired">'+ch.allowedSenders.length+' sender(s)</span>';
          }else if(ch.type==='discord'){
            detail+=' '+(ch.botUsername?'@'+esc(ch.botUsername):'');
          }else{
            detail+=' <span class="badge badge-webhook">webhook</span>';
          }
          return '<div style="padding:4px 0;font-size:12px"><span class="badge badge-'+esc(ch.type)+'">'+esc(ch.type)+'</span> '+detail+'</div>';
        }).join('');
      return '<div class="card"><div class="card-header"><span class="card-title"><code>'+esc(s.userId.slice(0,12))+'...</code></span><span style="display:flex;align-items:center;gap:6px">'+wsStatus+
        ' <button type="button" class="btn btn-primary btn-sm" onclick="viewMessages(&apos;'+esc(s.userId)+'&apos;)">Messages</button>'+
        ' <button type="button" class="btn btn-danger btn-sm" onclick="delSession(&apos;'+esc(s.userId)+'&apos;)">Delete</button></span></div>'+
        '<div class="channel-detail">Created: '+fmtTime(s.createdAt)+' | Channels: '+s.channels.length+' | ID: <code>'+esc(s.userId)+'</code></div>'+
        '<div style="margin-top:8px">'+channels+'</div></div>';
    }).join('');
  }

  document.getElementById('session-pager').innerHTML=total<=PAGE_SIZE?'':
    '<span class="pager-info">Showing '+(start+1)+'–'+Math.min(start+PAGE_SIZE,total)+' of '+total+'</span>'+
    '<button type="button" class="btn btn-sm" onclick="sessionPage=Math.max(0,sessionPage-1);renderSessions()"'+(sessionPage===0?' disabled':'')+'>Prev</button>'+
    '<button type="button" class="btn btn-sm" onclick="sessionPage=Math.min('+(pages-1)+',sessionPage+1);renderSessions()"'+(sessionPage>=pages-1?' disabled':'')+'>Next</button>';
}

function renderMessages(){
  const filtered=allMessages.filter(m=>matchMessage(m,msgFilter));
  const total=filtered.length;
  const pages=Math.max(1,Math.ceil(total/MSG_PAGE_SIZE));
  msgPage=Math.min(msgPage,pages-1);
  const start=msgPage*MSG_PAGE_SIZE;
  const page=filtered.slice(start,start+MSG_PAGE_SIZE);

  const mt=document.getElementById('messages');
  if(page.length===0){
    mt.innerHTML='<tr><td colspan="6" class="empty">No messages'+(msgFilter?' matching "'+esc(msgFilter)+'"':'')+'</td></tr>';
  } else {
    mt.innerHTML=page.map(m=>
      '<tr>'+
      '<td class="ts" title="'+esc(fmtTime(m.timestamp))+'">'+ago(m.timestamp)+'</td>'+
      '<td><span class="badge badge-'+m.direction+'">'+m.direction+'</span></td>'+
      '<td>'+esc(m.from)+'</td>'+
      '<td><span class="badge badge-'+esc(m.channelType)+'">'+esc(m.channelType)+'</span> '+esc(m.channelId)+'</td>'+
      '<td><code>'+esc(m.userId)+'</code></td>'+
      '<td class="msg-content" title="'+esc(m.content)+'">'+esc(m.content)+'</td>'+
      '</tr>'
    ).join('');
  }

  document.getElementById('msg-pager').innerHTML=total<=MSG_PAGE_SIZE?'':
    '<span class="pager-info">Showing '+(start+1)+'–'+Math.min(start+MSG_PAGE_SIZE,total)+' of '+total+'</span>'+
    '<button type="button" class="btn btn-sm" onclick="msgPage=Math.max(0,msgPage-1);renderMessages()"'+(msgPage===0?' disabled':'')+'>Prev</button>'+
    '<button type="button" class="btn btn-sm" onclick="msgPage=Math.min('+(pages-1)+',msgPage+1);renderMessages()"'+(msgPage>=pages-1?' disabled':'')+'>Next</button>';
}

function filterSessions(){
  sessionFilter=document.getElementById('session-search').value;
  sessionPage=0;
  renderSessions();
}

function filterMessages(){
  msgFilter=document.getElementById('msg-search').value;
  msgPage=0;
  renderMessages();
}

async function load(){
  document.getElementById('status').textContent='Loading...';
  try{
    const fetchStart=Date.now();
    const r=await fetch('/admin/status');
    const fetchMs=Date.now()-fetchStart;
    if(r.status===401){location.href='/admin/login';return}
    const d=await r.json();

    if(d.status==='initializing'||d.kvInitializing){
      document.getElementById('status').textContent='Server initializing... (retrying in 2s)';
      document.getElementById('stats').innerHTML='<div class="stat"><div class="stat-value stat-warn">Initializing</div><div class="stat-label">Storage</div></div>';
      setTimeout(load,2000);
      return;
    }

    const storageLabel = 'DO SQLite';
    document.getElementById('stats').innerHTML=
      '<div class="stat"><div class="stat-value '+(d.kv?'stat-ok':'stat-err')+'">'+(d.kv?'Connected':'Offline')+(d.kvError?' *':'')+'</div><div class="stat-label">'+storageLabel+'</div></div>'+
      '<div class="stat"><div class="stat-value">'+d.websockets+'</div><div class="stat-label">WebSockets</div></div>'+
      '<div class="stat"><div class="stat-value">'+d.sessions.length+'</div><div class="stat-label">Sessions</div></div>'+
      '<div class="stat"><div class="stat-value">'+Math.floor(d.uptime/60)+'m</div><div class="stat-label">Uptime</div></div>'+
      '<div class="stat"><div class="stat-value">'+(d.queryMs??'?')+'ms</div><div class="stat-label">Query Time</div></div>';

    allSessions=d.sessions;
    allMessages=d.recentMessages||[];
    renderSessions();
    renderMessages();

    document.getElementById('status').textContent='Updated '+new Date().toLocaleTimeString()+' (fetch: '+fetchMs+'ms, server: '+(d.queryMs??'?')+'ms)';
  }catch(e){
    document.getElementById('status').textContent='Error: '+e.message;
  }
}

async function viewMessages(userId){
  const dlg=document.getElementById('session-dialog');
  const body=document.getElementById('dialog-body');
  document.getElementById('dialog-title').textContent='Messages — '+userId.slice(0,12)+'...';
  body.innerHTML='<div class="empty">Loading...</div>';
  dlg.showModal();

  let cursor=undefined;
  let allMsgs=[];

  async function fetchPage(){
    const params=new URLSearchParams({limit:'50'});
    if(cursor)params.set('cursor',cursor);
    const r=await fetch('/admin/sessions/'+userId+'/messages?'+params);
    if(!r.ok){body.innerHTML='<div class="empty">Failed to load messages</div>';return}
    const d=await r.json();
    allMsgs=allMsgs.concat(d.messages);
    cursor=d.cursor;
    renderDrilldown();
  }

  function renderDrilldown(){
    if(allMsgs.length===0){
      body.innerHTML='<div class="empty">No messages for this session</div>';
      return;
    }
    body.innerHTML='<div style="margin-bottom:12px"><label class="visually-hidden" for="drill-search">Filter messages</label><input type="search" class="search-box" id="drill-search" placeholder="Filter messages..." oninput="drillFilter()" style="width:100%"></div>'+
      '<div id="drill-msgs"></div>'+
      (cursor?'<div style="text-align:center;margin-top:12px"><button type="button" class="btn btn-primary" id="drill-more">Load more</button></div>':'');
    drillFilter();
    if(cursor){document.getElementById('drill-more').onclick=fetchPage}
  }

  window.drillFilter=function(){
    const q=(document.getElementById('drill-search')?.value||'').toLowerCase();
    const filtered=q?allMsgs.filter(m=>
      m.content.toLowerCase().includes(q)||m.from.toLowerCase().includes(q)||
      m.channelType.toLowerCase().includes(q)||(m.channelId||'').toLowerCase().includes(q)
    ):allMsgs;
    const container=document.getElementById('drill-msgs');
    if(!container)return;
    if(filtered.length===0){container.innerHTML='<div class="empty">No messages matching "'+esc(q)+'"</div>';return}
    container.innerHTML=filtered.map(m=>{
      const dir=m.from==='agent'?'out':'in';
      return '<div class="msg-row">'+
        '<div class="msg-meta">'+
        '<span class="badge badge-'+dir+'">'+dir+'</span>'+
        '<span class="badge badge-'+esc(m.channelType)+'">'+esc(m.channelType)+'</span>'+
        '<span style="color:#8b949e">'+esc(m.from)+'</span>'+
        '<code>'+esc((m.channelId||'').slice(0,12))+'</code>'+
        '<span class="ts" title="'+esc(fmtTime(m.timestamp))+'">'+ago(m.timestamp)+'</span>'+
        '</div>'+
        '<div class="msg-body">'+esc(m.content)+'</div>'+
        '</div>';
    }).join('');
  };

  await fetchPage();
}

async function delSession(userId){
  if(!await modal({message:'Delete session '+userId.slice(0,12)+'…? This also removes its channels and cannot be undone.',okLabel:'Delete',danger:true}))return;
  const r=await fetch('/admin/sessions/'+userId,{method:'DELETE'});
  if(r.ok){load()}else{await modal({message:'Delete failed: '+(await r.json()).error,showCancel:false})}
}

load();
setInterval(load,10000);

async function loadKvPrefixes(){
  try{
    const r=await fetch('/admin/kv/prefixes');
    if(!r.ok)return;
    const d=await r.json();
    const sel=document.getElementById('kv-prefix');
    sel.innerHTML='<option value="">(all keys)</option>'+
      (d.prefixes||[]).map(p=>'<option value="'+esc(p.prefix)+'">'+esc(p.prefix)+' ('+p.count+')</option>').join('');
  }catch{}
}
async function browseKv(){
  const prefix=document.getElementById('kv-prefix').value;
  const limit=document.getElementById('kv-limit').value||'50';
  const status=document.getElementById('kv-status');
  status.textContent='Loading...';
  try{
    const r=await fetch('/admin/kv?prefix='+encodeURIComponent(prefix)+'&limit='+limit);
    const d=await r.json();
    status.textContent=d.count+' entries ('+d.ms+'ms)';
    const tbody=document.getElementById('kv-entries');
    tbody.innerHTML=(d.entries||[]).map(e=>
      '<tr><td style="font-family:monospace;font-size:11px;white-space:nowrap;">'+esc(e.key.join(' / '))+'</td>'+
      '<td style="font-family:monospace;font-size:11px;max-width:500px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="'+esc(JSON.stringify(e.value))+'">'+esc(JSON.stringify(e.value).slice(0,200))+'</td></tr>'
    ).join('')||'<tr><td colspan="2" style="color:#8b949e;text-align:center;">No entries</td></tr>';
  }catch(e){
    status.textContent='Error: '+e.message;
  }
}
loadKvPrefixes();
</script></body></html>`;
