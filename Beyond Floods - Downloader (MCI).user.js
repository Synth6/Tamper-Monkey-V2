// ==UserScript==
// @name         Beyond Floods - Downloader (MCI) - Simple
// @namespace    https://github.com/Synth6/Tampermonkey
// @version      3.2.0
// @description  Batch download and rename Beyond Floods PDFs with policy or quote reference; manual clipboard fallback.
// @match        https://natgen.beyondfloods.com/*
// @match        https://*.beyondfloods.com/*
// @run-at       document-idle
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @updateURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Beyond%20Floods%20-%20Downloader%20(MCI).user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Beyond%20Floods%20-%20Downloader%20(MCI).user.js
// ==/UserScript==

(function () {
  'use strict';
  const $ = (s, root=document) => root.querySelector(s);
  const all = (s, root=document) => [...root.querySelectorAll(s)];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const list = () => $('#documentsList');
  const barId = '__mci_bf_toolbar__';
  let running = false, waiting = false;
  function status(msg) { const e=$('#mci_bf_status'); if(e) e.textContent=msg; }
  function safe(s) { return String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim().replace(/[. ]+$/,'').slice(0,180); }
  function eligible(a) {
    try { const u=new URL(a.href,location.href); return u.origin===location.origin && /^\/Public\/(CombinedDocumentPdf|DownloadStoredPdfBuilder)$/i.test(u.pathname); } catch { return false; }
  }
  function docs() { return list() ? all('li > a[href]',list()).filter(eligible) : []; }
  function reference() {
    const vars = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window).Instanda?.Variables || {};
    const valid = v => /^\d{5}-\d{5}$/.test(String(v || '').trim());
    for (const k of ['NatGenPolicyNumber','BIN_carrier_policy_id_v2']) {
      const v=String(vars[k] || '').trim(); if(valid(v)) return v;
    }
    // Read only literal assignments, never execute page source.
    for (const k of ['NatGenPolicyNumber','BIN_carrier_policy_id_v2']) {
      for (const script of all('script:not([src])')) {
        const m=script.textContent.match(new RegExp("Instanda\\.Variables\\[['\"]"+k+"['\"]\\]\\s*=\\s*['\"]([^'\"]+)['\"]"));
        if(m) { const v=m[1].replace(/\\x([0-9a-f]{2})/gi,(_,h)=>String.fromCharCode(parseInt(h,16))); if(valid(v)) return v; }
      }
    }
    const found=new Set(docs().map(a=>a.textContent.match(/^\s*Policy_BFS_.*?_(\d{5}-\d{5})(?:_|\b)/i)?.[1]).filter(Boolean));
    if(found.size===1) return [...found][0];
    const q=String(vars.QuoteRef || '').trim();
    if(/^[A-Z0-9-]{3,30}$/i.test(q)) return 'Quote '+q;
    const h=$('.agent-all-docs-responsive h3')?.textContent.match(/Customer documents\s+([A-Z0-9-]{3,30})\s*$/i);
    return h ? 'Quote '+h[1] : '';
  }
  function filename(a, ref=reference()) {
    let t=a.textContent.trim().replace(/\.pdf$/i,'');
    if(/^QuoteSelected_BFS_/i.test(t)) t='Quote';
    else if(/^Policy_BFS_/i.test(t)) t='Policy';
    else if(/^InitialOnlinePaymentSubmitted$/i.test(t)) t='Initial Online Payment Submitted';
    else t=t.replace(/_/g,' ');
    return safe([ref,t].filter(Boolean).join(' - ')) + '.pdf';
  }
  function uniqueNames(anchors,ref) {
    const used=new Set(); return anchors.map(a=>{ const base=filename(a,ref).slice(0,-4); let n=base+'.pdf',i=2; while(used.has(n.toLowerCase())) n=base+' ('+(i++)+').pdf'; used.add(n.toLowerCase()); return n; });
  }
  function boxes() { return docs().map(a=>$('.mci-bf-item',a.parentElement)).filter(Boolean); }
  function sync() {
    const b=boxes(), count=b.filter(x=>x.checked).length, master=$('#mci_bf_select_all'), btn=$('#mci_bf_download');
    if(master) {master.checked=!!b.length&&count===b.length;master.indeterminate=count>0&&count<b.length;master.disabled=running;}
    if(btn){btn.textContent='Download Selected ('+count+')';btn.disabled=running||!count;}
    const clear=$('#mci_bf_clear');if(clear)clear.disabled=running||!count;
    b.forEach(x=>x.disabled=running);
  }
  function mark(a,msg,color) {
    let e=$('.mci-bf-result',a.parentElement);if(!e){e=document.createElement('span');e.className='mci-bf-result';a.after(e);}e.textContent=msg;e.style.color=color;
  }
  async function getPdf(a) {
    if(!eligible(a)) throw Error('Unsupported document link');
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),90000);
    try {
      const res=await fetch(a.href,{credentials:'same-origin',cache:'no-store',signal:controller.signal});
      if(!res.ok || new URL(res.url).origin!==location.origin) throw Error('HTTP '+res.status+' or unexpected redirect');
      const blob=await res.blob();
      if(await blob.slice(0,5).text()!=='%PDF-') throw Error('Server did not return a PDF');
      return new Blob([blob],{type:'application/pdf'});
    } finally {clearTimeout(timer);}
  }
  function save(blob,name) {
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);
    try {a.click();} finally {a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
  }
  async function batch() {
    if(running)return;
    const selected=docs().filter(a=>$('.mci-bf-item',a.parentElement)?.checked);
    if(!selected.length)return;
    const ref=reference();if(!ref){status('No policy or quote reference found. Use original links.');return;}
    const names=uniqueNames(selected,ref), page=location.href;running=true;sync();let sent=0,failed=0;
    try {
      for(let i=0;i<selected.length;i++) {
        const a=selected[i];if(location.href!==page||reference()!==ref||!a.isConnected){status('Page changed; batch stopped.');return;}
        status('Downloading '+(i+1)+'/'+selected.length+': '+names[i]);mark(a,'…','#64748b');
        try {const blob=await getPdf(a);if(location.href!==page||reference()!==ref||!a.isConnected){status('Page changed; batch stopped.');return;}save(blob,names[i]);sent++;mark(a,'✓ Sent to browser','#15803d');$('.mci-bf-item',a.parentElement).checked=false;}
        catch(e){failed++;mark(a,'✗ '+e.message,'#b91c1c');}
        await sleep(350);
      }
      status('Done. '+sent+' sent to browser; '+failed+' failed.');
    } finally {running=false;sync();}
  }
  function install() {
    if(!list())return;
    if(!$('#__mci_bf_style__')){
      const st=document.createElement('style');st.id='__mci_bf_style__';st.textContent=`.mci-bf-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:10px 0 12px;padding:8px 10px;border:1px solid #ddd;border-radius:8px;background:#fff;max-width:980px}.mci-bf-toolbar label{display:flex;align-items:center;gap:5px;margin:0;cursor:pointer}.mci-bf-toolbar button{border:1px solid #bbb;border-radius:6px;padding:6px 10px;background:#fff;color:#222}.mci-bf-toolbar button#mci_bf_download{background:#168445;color:white;font-weight:700}.mci-bf-toolbar button:disabled{opacity:.55;cursor:not-allowed}.mci-bf-status{font:12px system-ui;flex:1;min-width:150px;overflow-wrap:anywhere}.mci-bf-row{display:flex;align-items:center;gap:8px;margin:6px 0!important}.mci-bf-item{width:16px;height:16px;margin:0!important;flex-shrink:0}.mci-bf-result{font:12px system-ui}`;document.head.append(st);
    }
    if(!document.getElementById(barId)){
      const bar=document.createElement('div');bar.id=barId;bar.className='mci-bf-toolbar';bar.innerHTML=`<label><input id="mci_bf_select_all" type="checkbox"> Select All</label><button type="button" id="mci_bf_clear">Clear</button><button type="button" id="mci_bf_download">Download Selected (0)</button><span id="mci_bf_status" class="mci-bf-status" role="status">Ready.</span>`;list().before(bar);
      $('#mci_bf_select_all').onchange=e=>{boxes().forEach(b=>b.checked=e.target.checked);sync();};
      $('#mci_bf_clear').onclick=()=>{boxes().forEach(b=>b.checked=false);sync();};$('#mci_bf_download').onclick=batch;
    }
    for(const a of docs()){
      const li=a.parentElement;if(li.dataset.mciBf==='1')continue;li.dataset.mciBf='1';li.classList.add('mci-bf-row');
      const cb=document.createElement('input');cb.type='checkbox';cb.className='mci-bf-item';cb.setAttribute('aria-label','Select '+a.textContent.trim());cb.onchange=sync;li.insertBefore(cb,a);
      a.addEventListener('click',()=>{const ref=reference();if(!ref)return;const name=filename(a,ref).slice(0,-4);try{GM_setClipboard(name,'text');status('Filename copied: '+name);}catch{status('Clipboard unavailable.');}},true);
    }
    sync();
  }
  async function start(){if(waiting)return;waiting=true;try{for(let i=0;i<50&&!list();i++)await sleep(500);if(list())install();}finally{waiting=false;}}
  window.addEventListener('mci:flood-beyond',start);
  if(location.pathname.toLowerCase().startsWith('/public/')||list())start();
})();
