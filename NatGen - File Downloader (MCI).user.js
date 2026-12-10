// ==UserScript==
// @name         NatGen - File Downloader (MCI)
// @namespace    mci-tools
// @version      1.0.3
// @description  Batch download and rename policy history PDFs; native preview clipboard fallback.
// @match        https://natgenagency.com/*
// @match        https://*.natgenagency.com/*
// @run-at       document-idle
// @grant        none
// @updateURL    https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/NatGen%20-%20File%20Downloader%20(MCI).user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/NatGen%20-%20File%20Downloader%20(MCI).user.js
// ==/UserScript==
(function () {
  'use strict';
  const ID='__mciNatGenDownloader__', TABLE='#ctl00_MainContent_PolicyHistoryControl2_dgPolicyHistory', LINK='a.btnView.pdfButton[lib]';
  let lastTrigger=0, state=null;
  const policy=()=>document.getElementById('ctl00_lblHeaderPageTitleTop')?.textContent.trim().replace(/\s+/g,'')||'';
  const clean=s=>s.replace(/[\\/:*?"<>|\x00-\x1f]/g,'-').replace(/[. ]+$/,'');
  function info(row){
    const link=row.querySelector(LINK), lib=link?.getAttribute('lib'), p=policy();
    if(!p||!/^\d+$/.test(lib||'')||!Number.isSafeInteger(Number(lib))) return null;
    const activity=(Array.from(row.cells[2]?.querySelectorAll('p')||[]).map(x=>x.textContent.trim()).filter(Boolean).join(' ')||row.cells[2]?.textContent.trim()||'Document');
    const date=[row.cells[1],row.cells[0]].map(x=>x?.textContent.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)).find(Boolean);
    return {lib,p,base:clean(p+'_'+activity+(date?' '+date.slice(1).join('-'):'')),row,link};
  }
  function toast(s){let el=document.getElementById(ID+'msg');if(!el){el=document.createElement('div');el.id=ID+'msg';el.style.cssText='position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#222;color:white;padding:8px 14px;border-radius:6px;z-index:2147483647;pointer-events:none';document.body.append(el);}el.textContent=s;clearTimeout(el.timer);el.timer=setTimeout(()=>el.remove(),2200);}
  function copy(s){navigator.clipboard.writeText(s).then(()=>toast('Filename copied.')).catch(()=>toast('Clipboard unavailable: '+s));}
  async function retrieve(item,signal){
    const token=document.querySelector('input[name="__RequestVerificationToken"]')?.value;
    if(!token||policy()!==item.p)throw Error('Policy or session changed');
    const res=await fetch('/WebMethods/FormsIssuance.asmx/GetFilePathV2',{method:'POST',credentials:'same-origin',redirect:'error',signal,headers:{'Content-Type':'application/json; charset=utf-8','Accept':'application/json','X-Requested-With':'XMLHttpRequest','__RequestVerificationToken':token},body:JSON.stringify({LibraryIndex:Number(item.lib)})});
    if(!res.ok)throw Error('Document lookup HTTP '+res.status);
    const {d}=await res.json();
    if(typeof d!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(d))throw Error('Invalid document reference');
    const pdf=await fetch('/Policy/DisplayPDF.aspx?iid='+encodeURIComponent(d),{credentials:'same-origin',redirect:'error',signal,cache:'no-store'});
    if(!pdf.ok)throw Error('PDF HTTP '+pdf.status);
    const blob=await pdf.blob();
    if(await blob.slice(0,5).text()!=='%PDF-')throw Error('Response is not a PDF');
    if(policy()!==item.p)throw Error('Policy changed');
    return new Blob([blob],{type:'application/pdf'});
  }
  function save(blob,name){const url=URL.createObjectURL(blob), a=document.createElement('a');a.href=url;a.download=name+'.pdf';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
  function refresh(s){if(state!==s)return;const table=document.querySelector(TABLE);if(!table||policy()!==s.p){stop();return;}if(s.table!==table){s.table=table;}if(s.bar.nextElementSibling!==table)table.before(s.bar);
    for(const [row,entry] of s.entries)if(!table.contains(row)||info(row)?.lib!==entry.lib){entry.wrap.remove();s.entries.delete(row);}
    for(const row of table.rows){if(s.entries.has(row))continue;const item=info(row);if(!item)continue;const wrap=document.createElement('span'),cb=document.createElement('input'),mark=document.createElement('span');wrap.style.cssText='display:inline-flex;align-items:center;gap:3px;margin-right:5px;vertical-align:middle';cb.type='checkbox';cb.title='Select '+item.base;cb.style.cssText='width:15px;height:15px;margin:0;cursor:pointer';cb.checked=s.selected.has(item.lib);cb.disabled=s.busy;wrap.append(cb,mark);row.cells[0].prepend(wrap);const entry={...item,wrap,cb,mark};s.entries.set(row,entry);cb.addEventListener('change',()=>{if(cb.checked)s.selected.add(item.lib);else s.selected.delete(item.lib);update(s);});wrap.addEventListener('click',e=>e.stopPropagation());}
    const available=new Set([...s.entries.values()].map(x=>x.lib));for(const lib of s.selected)if(!available.has(lib))s.selected.delete(lib);update(s);
  }
  function update(s){for(const e of s.entries.values()){e.cb.checked=s.selected.has(e.lib);e.cb.disabled=s.busy;e.mark.textContent=s.results.get(e.lib)||'';e.mark.style.color=e.mark.textContent==='✓'?'#168445':'#b91c1c';}s.download.textContent='Download Selected ('+s.selected.size+')';s.download.disabled=s.busy||!s.selected.size;s.all.disabled=s.clear.disabled=s.busy;s.cancel.hidden=!s.busy;}
  async function batch(s){if(s.busy)return;const unique=new Map();for(const e of s.entries.values())if(s.selected.has(e.lib))unique.set(e.lib,e);const items=[...unique.values()];if(!items.length)return;s.busy=true;s.controller=new AbortController();const signal=s.controller.signal;update(s);const names=new Set();let count=0;
    try{for(const item of items){if(signal.aborted||state!==s)break;let name=item.base,n=2;while(names.has(name.toLowerCase()))name=item.base+' ('+n+++')';names.add(name.toLowerCase());s.status.textContent='Downloading '+(count+1)+' / '+items.length;try{const blob=await retrieve(item,signal);if(signal.aborted||state!==s)break;save(blob,name);s.results.set(item.lib,'✓');s.selected.delete(item.lib);count++;update(s);await new Promise(r=>setTimeout(r,350));}catch(e){if(!signal.aborted){s.results.set(item.lib,'✗');s.status.textContent='Stopped: '+e.message;update(s);}return;}}s.status.textContent=signal.aborted?'Cancelled':count+' sent to browser';}finally{s.busy=false;s.controller=null;update(s);}}
  function stop(){const s=state;if(!s)return;state=null;delete window[ID];s.controller?.abort();s.observer.disconnect();s.bar.remove();for(const e of s.entries.values())e.wrap.remove();document.removeEventListener('click',s.preview,true);toast('NatGen downloader off.');}
  function activate(){if(state){stop();return;}const table=document.querySelector(TABLE),p=policy();if(!table||!p||!table.querySelector(LINK)){toast('NatGen: No policy PDF rows found.');return;}
    const bar=document.createElement('div');bar.style.cssText='display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:6px;margin:4px 0;background:#f3f5f7;border:1px solid #cbd5e1;border-radius:5px;font:12px Arial,sans-serif';const label=document.createElement('b');label.textContent='MCI Downloader';bar.append(label);
    function button(text,fn,green=false){const b=document.createElement('button');b.type='button';b.textContent=text;b.style.cssText='cursor:pointer;padding:4px 9px;border:1px solid #b6c0ca;border-radius:4px;background:'+(green?'#168445;color:white':'white;color:#222');b.addEventListener('click',fn);bar.append(b);return b;}
    const s={p,table,bar,entries:new Map(),selected:new Set(),results:new Map(),busy:false};state=s;window[ID]=s;
    s.all=button('Select All',()=>{for(const e of s.entries.values())s.selected.add(e.lib);update(s);});s.clear=button('Clear',()=>{s.selected.clear();update(s);});s.download=button('Download Selected',()=>batch(s),true);s.cancel=button('Cancel',()=>s.controller?.abort());s.status=document.createElement('span');bar.append(s.status);
    s.preview=e=>{const target=e.target instanceof Element?e.target:null;const a=target?.closest('a.pdfButton,a.pdfTrigger');const row=a?.closest('tr');if(row&&s.table.contains(row)){const item=info(row);if(item)copy(item.base);}};document.addEventListener('click',s.preview,true);
    table.before(bar);refresh(s);let queued=false;s.observer=new MutationObserver(records=>{if(queued||state!==s)return;if(!records.some(r=>Array.from(r.addedNodes).concat(Array.from(r.removedNodes)).some(n=>n.nodeType===1&&(n.matches?.('tr,table')||n.querySelector?.('tr,table')))))return;queued=true;setTimeout(()=>{queued=false;refresh(s);},50);});s.observer.observe(document.body,{childList:true,subtree:true});toast('NatGen downloader on.');
  }
  function trigger(detail){if(!['erie-natgen','natgen'].includes(detail?.tool))return;const now=Date.now();if(now-lastTrigger<250)return;lastTrigger=now;activate();}
  window.addEventListener('message',e=>{if(e.origin===location.origin&&e.data?.__mci==='run-file-downloader')trigger(e.data.detail);});window.addEventListener('mci:file-downloader',e=>trigger(e.detail),true);document.addEventListener('mci:file-downloader',e=>trigger(e.detail),true);
})();
