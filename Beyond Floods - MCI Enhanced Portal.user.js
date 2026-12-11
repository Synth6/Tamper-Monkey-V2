// ==UserScript==
// @name         Beyond Floods - MCI Enhanced Portal
// @namespace    MCI
// @version      0.3.6
// @description  Read-only customer and policy navigation for Beyond Floods and BillitNow.
// @match        https://natgen.beyondfloods.com/Public/AgentDashboard*
// @match        https://natgen.beyondfloods.com/Public/RetrieveQuote*
// @match        https://natgen.beyondfloods.com/Public/UserDefinedSearch*
// @match        https://www.billitnow.com/Apps/PolicyList.aspx*
// @match        https://billitnow.com/Apps/PolicyList.aspx*
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @grant        unsafeWindow
// @connect      billitnow.com
// @connect      www.billitnow.com
// @updateURL    https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Beyond%20Floods%20-%20MCI%20Enhanced%20Portal.user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Beyond%20Floods%20-%20MCI%20Enhanced%20Portal.user.js
// @run-at       document-idle
// ==/UserScript==
(() => {
  'use strict';
  const BF='https://natgen.beyondfloods.com', BILL='https://www.billitnow.com';
  const isBF=location.origin===BF;
  const isBillList=!isBF && ['https://www.billitnow.com','https://billitnow.com'].includes(location.origin) && /^\/Apps\/PolicyList\.aspx$/i.test(location.pathname);
  if(isBF && !document.body.classList.contains('logged-in-broker')) return;
  if(!isBF){
    if(!isBillList || !/BeyondFloods/i.test(document.querySelector('#hylSignOut')?.getAttribute('href')||'') || [...new URLSearchParams(location.search).keys()].some(k=>k.toLowerCase()==='parentid')) return;
    if(new URLSearchParams(location.search).get('mciView')==='original' || location.hash==='#mci-original') return;
  }
  const dashboard = /^\/Public\/AgentDashboard\/?$/i.test(location.pathname);
  if (isBF && !dashboard) {
    // Preserve the native carrier-search fallback without mounting our dashboard.
    if (/^\/Public\/(RetrieveQuote|UserDefinedSearch)\/?$/i.test(location.pathname)) {
      const renameExport = () => { const b=document.querySelector('[data-action="open-excel-file"]'); if(b && b.textContent!=='Export Policy Results (XML)') b.textContent='Export Policy Results (XML)'; };
      renameExport();
      const observer=new MutationObserver(renameExport);
      observer.observe(document.body,{childList:true,subtree:true});
      window.addEventListener('pagehide',()=>observer.disconnect(),{once:true});
      if(location.hash.startsWith('#mci-policy=')) {
        let p=''; try { p=decodeURIComponent(location.hash.slice(12)); } catch {}
        if(/^\d[\d-]+$/.test(p)) {
          const apply=()=>{
            const f=[...document.querySelectorAll('form[id^="searchForm"]')].find(form=>[...form.querySelectorAll('input[name$=".ParameterName"]')].some(x=>x.value==='NatGenPolicyNumber'));
            const k=f&&[...f.querySelectorAll('input[name$=".ParameterName"]')].find(x=>x.value==='NatGenPolicyNumber');
            const field=k&&f.elements.namedItem(k.name.replace('.ParameterName','.ParameterValue'));
            const button=document.querySelector('#agentSearchButton');
            if(!field||!button)return false;
            field.value=p;history.replaceState(null,'',location.pathname+location.search);button.click();return true;
          };
          if(!apply()) { const wait=new MutationObserver(()=>{if(apply())wait.disconnect();});wait.observe(document.body,{childList:true,subtree:true});setTimeout(()=>wait.disconnect(),30000);window.addEventListener('pagehide',()=>wait.disconnect(),{once:true}); }
        }
      }
    }
    return;
  }
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const el=(tag,text,cls)=>{const x=document.createElement(tag); if(text!=null)x.textContent=text;if(cls)x.className=cls;return x;};
  function safeLink(raw,base,paths){try{const u=new URL(String(raw||'').replace(/&amp;/g,'&'),base);return u.protocol==='https:'&&['billitnow.com','www.billitnow.com'].includes(u.hostname)&&paths.includes(u.pathname.toLowerCase())?u.href:null;}catch{return null;}}
  function formatLocation(value){return clean(value).replace(/\s*\.\s*(?=[A-Z]{2}\s*[-, ]?\d{5}\b)/g,', ').replace(/\b([A-Z]{2})\s*-\s*(?=\d{5}\b)/g,'$1 ');}
  function customers(doc,base){const t=doc.querySelector('table[id$="_gridEntity"]');if(!t)return null;return [...t.rows].flatMap(r=>{const a=r.querySelector('a[href*="EntityDetail.aspx"]');const href=a&&safeLink(a.getAttribute('href'),base,['/apps/entitydetail.aspx']);return href?[{name:clean(a.textContent),detail:formatLocation(r.cells[1]?.textContent),href}]:[];});}
  function policies(doc,base){for(const t of doc.querySelectorAll('table')){const rows=[...t.rows];const h=rows.find(r=>{const a=[...r.cells].map(c=>clean(c.textContent).toLowerCase());return a.includes('policy')&&a.includes('policyholder')&&a.includes('effective date');});if(!h)continue;const ix=[...h.cells].map(c=>clean(c.textContent).toLowerCase());const get=(r,k)=>clean(r.cells[ix.indexOf(k)]?.textContent);return rows.slice(rows.indexOf(h)+1).flatMap(r=>{const p=get(r,'policy'),n=get(r,'policyholder');if(!/^\d[\d-]+$/.test(p)||!n)return [];const a=r.querySelector('a[href*="PolicyDetail.aspx"]'),c=r.querySelector('a[href*="EntityDetail.aspx"]');return [{name:n,policy:p,inactive:r.matches(".DullItem")||!!r.querySelector(".DullItem"),effective:get(r,'effective date'),expires:get(r,'expiration date'),premium:get(r,'total premium'),href:a&&safeLink(a.getAttribute('href'),base,['/apps/policydetail.aspx']),customer:c&&safeLink(c.getAttribute('href'),base,['/apps/entitydetail.aspx'])}];});}return null;}
  const dashboardAnchor=document.querySelector(isBF?'.instanda-main-content-container':'#content');if(!dashboardAnchor)return;
  const panel=el('section');panel.id='mci-bf-portal';const root=panel.attachShadow({mode:'open'});
  root.innerHTML=`<style>:host{display:block;max-width:1400px;margin:16px auto;padding:0 12px;font:14px/1.45 system-ui,Segoe UI,sans-serif;color:#172b3b;text-align:left}*{box-sizing:border-box} .shell{background:#fff;border:1px solid #cdd9e3;border-radius:12px;overflow:hidden;box-shadow:0 4px 18px #1232}.head{background:#12374c;color:white;padding:15px 18px;display:flex;align-items:center;gap:10px;flex-wrap:wrap}.head strong{font-size:19px}.head small{color:#d2e4ed}.spacer{flex:1}.body{padding:16px}.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px}button,a.btn{font:inherit;font-weight:600;border:1px solid #bccbd5;background:#fff;color:#18394d;padding:7px 12px;border-radius:6px;cursor:pointer;text-decoration:none;display:inline-block}button:hover,a.btn:hover{background:#eaf3f8}button:disabled{opacity:.5;cursor:default}.primary,.active{background:#176c86;color:white;border-color:#176c86}.primary:hover,.active:hover{background:#14596d}.head button{background:#fff;color:#12374c}select{font:inherit;color:#18394d;background:white;border:1px solid #b9c9d4;border-radius:6px;padding:9px}th button.sort{background:transparent;border:0;padding:0;color:inherit;font:inherit;font-weight:700;white-space:nowrap}th button.sort:hover{text-decoration:underline}th button.sort:focus-visible{outline:2px solid #176c86;outline-offset:3px}tbody tr.inactive>td{background:#ededed;color:#626b73}tbody tr.inactive:hover>td{background:#e2e2e2}tbody tr.inactive .customerlink,tbody tr.inactive .textlink{color:#526674}.inactive-label{display:block;font-size:11px;color:#626b73;font-weight:500}input{font:inherit;border:1px solid #b9c9d4;border-radius:6px;padding:9px;min-width:180px;flex:1}.status{font-size:13px;color:#526674;margin:8px 0;white-space:pre-wrap}.error{color:#a52525}.connection{border:1px solid #e0c58a;background:#fffaf0;border-radius:7px;padding:12px;margin:8px 0;color:#563c13}.connection .row{margin:8px 0 0}.tablewrap{overflow:auto}table{width:100%;border-collapse:collapse;font:inherit}th,td{text-align:left;padding:9px 8px;border-bottom:1px solid #e0e7ec;white-space:nowrap}th{background:#eef4f7;color:#36536a}tbody tr:hover{background:#f5f9fb}td .btn,td button{padding:5px 8px;font-size:12px;margin-right:4px}.note{font-size:12px;color:#60717d;margin-top:12px}.hidden{display:none!important}.terms{padding:12px;background:#f0f6f8;white-space:normal}.term{display:flex;gap:12px;align-items:center;flex-wrap:wrap;background:white;border:1px solid #cdd9e3;border-radius:7px;padding:12px;margin:6px 0}.term span{white-space:normal}.textlink{border:0;padding:0!important;color:#176c86;text-decoration:underline;background:transparent}.customerlink{color:#176c86;text-decoration:underline;font-weight:600}.customerlink:hover{color:#12374c}.customerlink:focus-visible{outline:2px solid #176c86;outline-offset:3px}.term .docs{background:#168445;color:white}.external::after{content:" ↗";font-size:.85em;opacity:.8}.term-info{flex:1;min-width:240px}.term-actions{display:flex;gap:6px;align-items:center;margin-left:auto;flex-shrink:0}.term-title{display:block;margin-bottom:3px}.term-status{font-weight:700}.term-status.issued{color:#168445}.term-status.cancelled{color:#b42323}.term-status.expired{color:#64748b}.term-status.other{color:#946200}.term-error{font-size:12px;color:#a52525;white-space:normal}.loadbox{display:flex;align-items:center;justify-content:center;gap:12px;padding:22px 12px;background:#f5f9fb;border:1px solid #e0e7ec;border-radius:7px;margin:8px 0;color:#18394d}.loadbox.compact{justify-content:flex-start;padding:8px 12px}.loadspinner{width:26px;height:26px;flex:none;border:3px solid #d5e4eb;border-top-color:#176c86;border-radius:50%;animation:mci-spin .8s linear infinite}.loadbox.compact .loadspinner{width:19px;height:19px}.loadbox small{display:block;color:#526674}@keyframes mci-spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.loadspinner{animation:none}}
.policy-open{background:#e5f2fa;color:#17577a;border-color:#a9cddd}.policy-open:hover{background:#cee6f5}.policy-close{background:#fce8e8;color:#a12525;border-color:#e6b0b0}.policy-close:hover{background:#f6d3d3}tbody tr.expanded:not(.inactive)>td{background:#eaf4fa}tbody tr.expanded:not(.inactive):hover>td{background:#e0eff8}tbody tr.expanded>td:first-child{box-shadow:inset 3px 0 #4489ac}.terms{padding:0 8px 10px 30px;background:white;white-space:normal}.terms-panel{background:#f0f6f8;border:1px solid #cddde7;border-left:3px solid #4489ac;border-radius:0 0 8px 8px;padding:12px}.terms-row:hover{background:white!important}.terms-panel>.row{margin-bottom:8px}.terms-panel .row strong{flex:1}.terms-panel .term:last-child{margin-bottom:0}
</style><div class="shell"><div class="head"><strong>Beyond Floods · MCI</strong><small>Enhanced Portal v0.3.6</small><span class="spacer"></span><button id="original" type="button">Original View</button></div><div class="body" id="body"><div class="row" id="nav"></div><div class="row"><input id="filter" placeholder="Filter name, policy, city, state or ZIP…"><label for="policy-filter">Show:</label><select id="policy-filter"><option value="all">All Policies</option><option value="active">Active Only</option><option value="inactive">Inactive Only</option></select><button id="close-all" class="policy-close hidden" type="button">Close All</button><button id="refresh" type="button">Refresh</button><button id="cancel" type="button" disabled>Cancel</button></div><div id="status" class="status" role="status" aria-live="polite"></div><div id="connection" class="connection hidden"><strong>BillitNow connection unavailable</strong><div id="connection-message" class="status"></div><div class="row" id="connection-actions"></div></div><div id="loading" class="loadbox hidden" role="status" aria-live="polite"><span class="loadspinner" aria-hidden="true"></span><div><strong id="loading-title"></strong><small id="loading-detail"></small></div></div><div id="tablewrap" class="tablewrap"><table><thead id="thead"></thead><tbody id="tbody"></tbody></table></div><div class="note">Read-only navigation · Existing carrier login required · Records are held only in this page's memory. Automatic connection checks are limited to one recovery attempt per page.</div></div></div>`;
  const $=id=>root.getElementById(id);const btn=(label,fn)=>{const b=el('button',label);b.type='button';b.addEventListener('click',fn);return b;};
  function externalButton(label,fn){const b=btn(label,fn);b.classList.add('external');b.title='Open in new tab';return b;}
  function link(label,href){const a=el('a',label,'btn');a.href=href;a.target='_blank';a.rel='noopener noreferrer';a.classList.add('external');a.title='Open in new tab';return a;}
  if(!isBF)$('nav').append(link('Beyond Floods Dashboard',BF+'/Public/AgentDashboard'));
  if(!isBF)$('nav').append(link('Carrier Search',BF+'/Public/RetrieveQuote'));
  $('nav').append(link('BillitNow',BILL+'/Apps/Welcome.aspx'),link('Original Policy List',BILL+'/Apps/PolicyList.aspx?mciView=original'));
  if(isBF){const q=document.querySelector('a[href*="StartNewQuote"]');if(q)$('nav').append(link('New Quote',q.href));}
  let mode='policies', records=[], req=null, generation=0, original=false;const cache=new Map();const termCache=new Map();const expanded=new Map(), termControllers=new Map();
  const old=[];
  const origCandidates=isBF?[]:[...dashboardAnchor.children].filter(e=>e.matches('h1.video-link,h2,#content-normal'));
  for(const e of origCandidates)if(e){old.push([e,e.style.display]);e.style.display='none';}
  if(isBF){
    const nativeStyle=el('style');
    nativeStyle.textContent=`
      .mci-bf-native .instanda-agentdashboard-default-content > .welcome-banner-wrapper,
      .mci-bf-native .instanda-agentdashboard-default-content > .step {display:none!important}
      .mci-bf-native .agentDashboardResultsContainerCustom {width:100%;max-width:1400px;margin:0 auto 24px;padding:0 12px;box-sizing:border-box;color:#172b3b;font:14px/1.45 system-ui,Segoe UI,sans-serif}
      .mci-bf-native .agentDashboardResultsContainerCustom > #agentSearchControl,
      .mci-bf-native .agentDashboardResultsContainerCustom > .agentDashboardTableContainer {background:#fff;border:1px solid #cdd9e3;border-radius:10px;padding:14px 16px;margin:0 0 12px;box-shadow:0 3px 12px #1231;box-sizing:border-box}
      .mci-bf-native #searchTitle,.mci-bf-native .agentDashboardTableContainer > h4 {color:#12374c;font:600 16px/1.4 system-ui,Segoe UI,sans-serif;margin:0 0 12px;display:flex;justify-content:space-between;align-items:center;gap:8px;text-transform:none}
      .mci-bf-native #agentSearchParameters .form-control {border:1px solid #b9c9d4;border-radius:6px;box-shadow:none;color:#172b3b}
      .mci-bf-native #agentSearchButton {background:#176c86;border-color:#176c86;border-radius:6px;color:white}
      .mci-bf-native .agentDashboardTableContainer table {font:inherit;width:100%}
      .mci-bf-native .agentDashboardTableContainer table th {background:#eef4f7;color:#36536a;padding:9px 8px}
      .mci-bf-native .agentDashboardTableContainer table td {padding:9px 8px;border-bottom:1px solid #e0e7ec}
      .mci-bf-native .agentDashboardTableContainer table a {color:#176c86}
      .mci-bf-collapse-toggle {display:none!important}
      .mci-bf-native .mci-bf-collapse-toggle {display:inline-block!important;border:1px solid #bccbd5;background:white;color:#18394d;border-radius:6px;padding:4px 9px;font:600 12px system-ui;cursor:pointer}
      .mci-bf-native .mci-bf-collapsed > :not(h3):not(h4) {display:none!important}
      .mci-bf-native .mci-bf-collapsed > h3,.mci-bf-native .mci-bf-collapsed > h4 {margin-bottom:0!important}
    `;
    document.head.append(nativeStyle);
    dashboardAnchor.classList.add('mci-bf-native');
    for(const selector of ['#agentSearchControl','#quotesContainerCustom','#policiesContainerCustom','#renewalsContainerCustom']){
      const section=dashboardAnchor.querySelector(selector),heading=section?.querySelector('h3,h4');
      if(!heading)continue;
      const toggle=btn('Collapse',()=>{const collapsed=section.classList.toggle('mci-bf-collapsed');toggle.textContent=collapsed?'Expand':'Collapse';toggle.setAttribute('aria-expanded',String(!collapsed));});
      toggle.className='mci-bf-collapse-toggle';toggle.setAttribute('aria-expanded','true');toggle.setAttribute('aria-controls',section.id);heading.append(toggle);
    }
  }
  $('original').onclick=()=>{original=!original;$('body').classList.toggle('hidden',original);$('original').textContent=original?'Enhanced View':'Original View';if(isBF)dashboardAnchor.classList.toggle('mci-bf-native',!original);for(const [e,display] of old)e.style.display=original?display:'none';};
  let recoveryPending=false, recoveryAway=false;
  let autoAttempted=false, autoActive=false, autoTimer=null, autoTab=null, autoDeadline=0;
  let restoreBillingOpen=null;
  function endAuto(){if(restoreBillingOpen){restoreBillingOpen();restoreBillingOpen=null;}autoActive=false;clearTimeout(autoTimer);autoTimer=null;if(autoTab){try{autoTab.close();}catch{}autoTab=null;}}
  function scheduleAuto(){
    if(!autoActive)return;
    if(Date.now()>=autoDeadline){endAuto();connectionFailure('Automatic Billing connection could not be verified.');return;}
    $('cancel').disabled=false;$('refresh').disabled=true;
    status('Connecting to BillitNow automatically…');
    autoTimer=setTimeout(()=>{autoTimer=null;if(autoActive)load(mode,true,true);},3000);
  }
  function startAuto(){
    if(!isBF||autoAttempted)return false;
    const a=document.getElementById('siteBillingLink');if(!a)return false;
    autoAttempted=true;autoActive=true;autoDeadline=Date.now()+45000;
    try{
      // Keep the carrier's live authentication handler. Intercept only an actual
      // HTTPS navigation to the known billing origins (or a named carrier launch).
      const page=unsafeWindow;
      const originalOpen=page.open;
      const target=(a.getAttribute('target')||'BillItNow').toLowerCase();

      function candidate(raw,name){
        if(!raw||typeof raw!=='string')return null;
        let u;try{u=new URL(raw,location.href);}catch{return null;}
        if(u.protocol!=='https:'||u.username||u.password)return null;
        const named=String(name||'').toLowerCase()===target;
        const billing=[BILL,'https://billitnow.com'].includes(u.origin);
        // The actual carrier AJAX success handler calls window.open(response, "_blank") asynchronously.
        return (billing&&(named||String(name||'').toLowerCase()==='_blank'))?u:null;
      }
      function background(u){
        if(autoTab)return false;
        try{const tab=GM_openInTab(u.href,{active:false,insert:true,setParent:true});if(!tab||typeof tab.close!=='function')return false;autoTab=tab;return true;}catch{return false;}
      }
      function intercepted(raw,name,...args){
        const u=autoActive&&candidate(raw,name);
        if(u&&background(u)){
          // One navigation only; the original handler ignores the return value.
          if(restoreBillingOpen){restoreBillingOpen();restoreBillingOpen=null;}
          return null;
        }
        return Reflect.apply(originalOpen,this,[raw,name,...args]);
      }
      // If the click handler populates href, intercept its default link action
      // after the handler runs. Never intercept form submissions or blank popups.
      function afterClick(event){
        if(!autoActive||event.defaultPrevented||!event.composedPath().includes(a))return;
        const u=candidate(a.getAttribute('href'),a.getAttribute('target'));
        if(u&&background(u))event.preventDefault();
      }
      // A deliberate manual Billing click takes precedence over automatic recovery.
      function manualClick(event){if(event.isTrusted&&event.composedPath().includes(a)){endAuto();stop();recoveryPending=true;recoveryAway=false;status('Return here after Billing opens to retry the connection.');$('refresh').disabled=false;$('cancel').disabled=true;}}
      page.open=intercepted;
      if(page.open!==intercepted)throw Error('Could not intercept carrier navigation');
      window.addEventListener('click',afterClick);
      window.addEventListener('click',manualClick,true);
      restoreBillingOpen=()=>{window.removeEventListener('click',afterClick);window.removeEventListener('click',manualClick,true);try{if(page.open===intercepted)page.open=originalOpen;}catch{}};
      a.click();

    }catch{if(!autoTab){endAuto();return false;}}
    scheduleAuto();return true;
  }
  function clearRecovery(){endAuto();recoveryPending=false;recoveryAway=false;$('connection').classList.add('hidden');}
  function openBilling(){endAuto();stop();const a=document.getElementById('siteBillingLink');if(!a){$('connection-message').textContent='Use the original carrier Billing menu to establish your session, then click Retry Connection.';return;}recoveryPending=true;recoveryAway=false;$('connection-message').textContent='Complete the carrier Billing connection, then return here. We will retry once when you return, or you can click Retry Connection.';try{a.click();}catch{recoveryPending=false;$('connection-message').textContent='Use the original Billing menu, then click Retry Connection.';}}
  function connectionFailure(message){if(autoActive){scheduleAuto();return;}if(startAuto())return;status(message,true);$('connection-message').textContent=message+(isBF?' Open Billing through the carrier to establish or renew your session, then retry.':' Return to Beyond Floods and use its original Billing menu, then retry here.');$('connection').classList.remove('hidden');}
  if(isBF)$('connection-actions').append(externalButton('Open Billing',openBilling));
  else $('connection-actions').append(link('Beyond Floods Dashboard',BF+'/Public/AgentDashboard'));
  $('connection-actions').append(btn('Retry Connection',()=>load(mode,true)));
  function markAway(){if(recoveryPending)recoveryAway=true;}
  function retryOnReturn(){if(recoveryPending&&recoveryAway&&!document.hidden&&document.hasFocus()){recoveryPending=false;recoveryAway=false;load(mode,true);}}
  window.addEventListener('blur',markAway);window.addEventListener('focus',retryOnReturn);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)markAway();else retryOnReturn();});
  function status(msg,error=false){
    const connecting=!error&&msg.startsWith('Connecting to BillitNow');
    const locations=!error&&msg.includes(' · Loading locations…');
    const fetching=!error&&/^Loading (policies|customers) from BillitNow/.test(msg);
    const busy=connecting||locations||fetching;
    $('status').textContent=busy?(locations?msg.split(' · Loading locations…')[0]:''):msg;
    $('status').classList.toggle('error',error);
    $('loading-title').textContent=connecting?'Connecting to BillitNow…':locations?'Loading customer locations…':'Loading customers and policies…';
    $('loading-detail').textContent=connecting?'Establishing your billing session automatically.':locations?'Retrieving locations for your policy records.':'Retrieving your agency records.';
    $('loading').classList.toggle('hidden',!busy);
    $('loading').classList.toggle('compact',records.length>0);
    $('tablewrap').classList.toggle('hidden',busy&&!records.length);
    $('tablewrap').setAttribute('aria-busy',String(busy));
  }
  function nativeSearch(p){const url=new URL(BF+'/Public/RetrieveQuote');url.hash='mci-policy='+encodeURIComponent(p);window.open(url.href,'_blank','noopener');}
  function searchForm(doc){return [...doc.querySelectorAll('form[id^="searchForm"]')].find(f=>[...f.querySelectorAll('input[name$=".ParameterName"]')].some(x=>x.value==='NatGenPolicyNumber'));}
  function carrierURL(raw,path){try{const u=new URL(raw,BF);return u.origin===BF&&u.pathname.toLowerCase()===path.toLowerCase()?u:null;}catch{return null;}}
  function parseTerms(html,p){const d=new DOMParser().parseFromString(html,'text/html'), out=[];for(const table of d.querySelectorAll('table.agentTable, table.agent-table, table#agentSearchResultsTable')){const headers=[...table.querySelectorAll('thead th')].map(x=>clean(x.textContent).toLowerCase());const at=(r,k)=>clean(r.cells[headers.indexOf(k)]?.textContent);for(const r of table.querySelectorAll('tbody > tr.active-quoteRow')){if(at(r,'policy number')!==p)continue;const a=r.querySelector('a[href*="ViewQuoteOrPolicy"]');const u=carrierURL(a?.getAttribute('href'),'/Public/ViewQuoteOrPolicy');if(!u||!u.searchParams.get('quoteRef')||!u.searchParams.get('packageId'))continue;out.push({ref:at(r,'quote reference id'),date:at(r,'term effective date'),status:at(r,'status'),premium:at(r,'premium'),total:at(r,'premium w fees / taxes'),tier:at(r,'selected coverage tier'),coverage:at(r,'coverages'),zone:at(r,'nfip flood zone'),url:u.href});}}return out.sort((a,b)=>new Date(b.date)-new Date(a.date));}
  function validateSearchResponse(j){
    if(!j||typeof j!=='object'||Array.isArray(j))throw Error('Unexpected carrier search response. Use the original Search Options below.');
    const v=j.ValidationErrors;
    const hasErrors=Array.isArray(v)?v.length>0:typeof v==='string'?v.trim().length>0:v&&typeof v==='object'?Object.keys(v).length>0:!!v;
    if(j.successResult===false||hasErrors){
      const messages=(Array.isArray(v)?v:[v]).flatMap(x=>typeof x==='string'?[x]:x&&typeof x==='object'?[x.ErrorMessage,x.Message,x.message].filter(y=>typeof y==='string'):[]);
      const detail=clean([typeof j.message==='string'?j.message:'',...messages].filter(Boolean).join(' · ')).slice(0,400);
      throw Error('Carrier search failed'+(detail?': '+detail:'. Use the original Search Options below.'));
    }
    if(Number(j.numberOfResults)!==0&&typeof j.policy!=='string')throw Error('Carrier response is missing policy results. Use the original Search Options below.');
  }
  let cachedSearchForm=null;
  async function getTerms(p,signal){let form=searchForm(document)||cachedSearchForm;if(!form){const res=await fetch(BF+'/Public/RetrieveQuote',{credentials:'same-origin',signal});if(!res.ok)throw Error('Search page HTTP '+res.status);const d=new DOMParser().parseFromString(await res.text(),'text/html');form=searchForm(d);cachedSearchForm=form||null;}if(!form)throw Error('Carrier search form unavailable. Sign in again or use the original Search Options below.');const data=new URLSearchParams(new FormData(form));for(const x of form.querySelectorAll('input[name$=".ParameterName"]'))data.set(x.name.replace('.ParameterName','.ParameterValue'),x.value==='NatGenPolicyNumber'?p:'');if(!data.get('__RequestVerificationToken'))throw Error('Search verification field missing. Reload the page.');data.set('pageNumber','1');const res=await fetch(BF+'/public/GetUserDefinedAgentSearchResults',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8','X-Requested-With':'XMLHttpRequest'},body:data,signal});if(!res.ok){cachedSearchForm=null;throw Error('Carrier search HTTP '+res.status);}let j;try{j=await res.json();validateSearchResponse(j);}catch(e){cachedSearchForm=null;throw e;}const terms=parseTerms(j.policy||'',p);const more=!!(j.navigate&&/btnNext|btnSeeAll/.test(j.navigate));if(!terms.length&&Number(j.numberOfResults)>0)throw Error('Carrier returned results, but no matching policy term could be read for this policy. Use the original Search Options below.');return {terms,more};}
  function cancelTerms(p){
    if(p===undefined){for(const ctl of termControllers.values())ctl.abort();termControllers.clear();return;}
    const ctl=termControllers.get(p);if(ctl){termControllers.delete(p);ctl.abort();}
  }
  function closeAllTerms(){cancelTerms();expanded.clear();render();}
  async function searchPolicy(p,force=false){
    if(!isBF){nativeSearch(p);return;}
    if(expanded.has(p)&&!force){cancelTerms(p);expanded.delete(p);render();return;}
    cancelTerms(p);
    const cached=termCache.get(p);
    if(cached&&!force&&Date.now()-cached.time<120000){expanded.set(p,cached);render();return;}
    const ctl=new AbortController();termControllers.set(p,ctl);const started=performance.now();
    expanded.set(p,{loading:true});render();const timer=setTimeout(()=>ctl.abort(),230000);
    try{const result=await getTerms(p,ctl.signal);if(termControllers.get(p)!==ctl)return;const state={...result,time:Date.now(),seconds:((performance.now()-started)/1000).toFixed(1)};expanded.set(p,state);termCache.set(p,state);}
    catch(e){if(termControllers.get(p)!==ctl)return;expanded.set(p,{error:ctl.signal.aborted?'Search cancelled or timed out.':e.message});}
    finally{clearTimeout(timer);if(termControllers.get(p)===ctl){termControllers.delete(p);render();}}
  }
  function money(v){const raw=String(v??'').trim();if(!/^\$?\s*-?\d[\d,]*(?:\.\d+)?$/.test(raw))return raw||'—';const n=Number(raw.replace(/[$,\s]/g,''));return Number.isFinite(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD'}):raw;}
  function coverageMoney(v){return String(v||'').replace(/\$\s*\d[\d,]*(?:\.\d+)?/g,m=>{const n=Number(m.replace(/[$,\s]/g,''));return Number.isFinite(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:Number.isInteger(n)?0:2,maximumFractionDigits:2}):m;});}
  function statusClass(v){return /^issued$/i.test(v)?'issued':/cancel/i.test(v)?'cancelled':/expired|lapsed/i.test(v)?'expired':'other';}
  function showTerms(r,cols){const termState=expanded.get(r.policy);const tr=el('tr',null,'terms-row'),cell=el('td',null,'terms'),td=el('div',null,'terms-panel');cell.colSpan=cols;cell.append(td);tr.append(cell);const header=el('div',null,'row');header.append(el('strong','Policy terms · '+r.policy),btn('Refresh terms',()=>searchPolicy(r.policy,true)));if(termState?.loading){header.append(btn('Cancel',()=>{cancelTerms(r.policy);expanded.set(r.policy,{error:'Search cancelled.'});render();}));}td.append(header);if(termState?.loading)td.append(el('div','Loading policy history from Beyond Floods…'));else if(termState?.error)td.append(el('div',termState.error,'error'));else {td.append(el('div',`${termState?.terms?.length||0} matching terms · ${termState?.seconds||'—'} sec · ${termState?.more?'More results may exist; use the original Search Options below.':'Returned page only.'}`,'status'));for(const t of termState?.terms||[]){const row=el('div',null,'term');const info=el('div',null,'term-info'),title=el('strong',t.date+' · ','term-title');title.append(el('span',t.status,'term-status '+statusClass(t.status)));info.append(title,el('span',`${t.tier} · ${money(t.premium)} · Premium incl. fees/taxes: ${money(t.total)} · Zone ${t.zone} · ${coverageMoney(t.coverage)}`));const actions=el('div',null,'term-actions');actions.append(link('Policy details',t.url));row.append(info,actions);const docs=btn('Documents',async()=>{const tab=window.open('about:blank','_blank');if(!tab){status('Popup blocked. Allow popups for Beyond Floods and retry.',true);return;}tab.opener=null;try{tab.document.title='Beyond Floods — Loading documents';tab.document.body.textContent='Loading policy documents from Beyond Floods…';}catch{}docs.disabled=true;docs.textContent='Opening…';try{const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),90000);let html;try{const res=await fetch(t.url,{credentials:'same-origin',signal:ctl.signal});if(!res.ok)throw Error('HTTP '+res.status);html=await res.text();}finally{clearTimeout(timer);}const d=new DOMParser().parseFromString(html,'text/html');const a=d.querySelector('a.btnViewDocs[href]');const u=carrierURL(a?.getAttribute('href'),'/Public/AgentAllDocs');const v=new URL(t.url);if(!u||u.searchParams.get('quoteRef')!==v.searchParams.get('quoteRef')||u.searchParams.get('packageId')!==v.searchParams.get('packageId'))throw Error('Document link could not be verified. Open Policy details instead.');if(tab.closed)throw Error('Document tab was closed. Click Documents to retry.');tab.location.replace(u.href);}catch(e){try{if(!tab.closed)tab.close();}catch{}status(e.message,true);}finally{docs.disabled=false;docs.textContent='Documents';}});docs.className='docs external';docs.title='Open documents in new tab';actions.append(docs);td.append(row);}}return tr;}
  let sortKey='name', sortDirection=1;
  const collator=new Intl.Collator('en-US',{numeric:true,sensitivity:'base'});
  function dateValue(v){const m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(clean(v));if(!m)return null;const [,mo,day,yr]=m.map(Number);const d=new Date(yr,mo-1,day);return d.getFullYear()===yr&&d.getMonth()===mo-1&&d.getDate()===day?d.getTime():null;}
  function premiumValue(v){const x=clean(v).replace(/[$,\s]/g,'');return /^-?\d+(?:\.\d+)?$/.test(x)?Number(x):null;}
  function compareRecords(a,b){
    const group=Number(!!a.inactive)-Number(!!b.inactive);if(group)return group;
    const numeric=['effective','expires','premium'].includes(sortKey);
    const value=r=>sortKey==='premium'?premiumValue(r[sortKey]):numeric?dateValue(r[sortKey]):clean(r[sortKey]);
    const x=value(a),y=value(b), missing=v=>v===null||v==='';
    if(missing(x)!==missing(y))return missing(x)?1:-1;
    const cmp=missing(x)?0:numeric?x-y:collator.compare(x,y);
    return sortDirection*cmp||collator.compare(a.name,b.name)||collator.compare(a.policy||'',b.policy||'');
  }
  function visibleRecords(){const q=clean($('filter').value).toLowerCase(),f=$('policy-filter').value;return records.filter(r=>[r.name,r.policy,r.detail].join(' ').toLowerCase().includes(q)&&(mode!=='policies'||f==='all'||(f==='inactive')===!!r.inactive)).sort(compareRecords);}
  function exportCSV(){if(!records.length)return;const rows=visibleRecords();const esc=v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replace(/"/g,'""')+'"';const fields=mode==='policies'?['name','detail','policy','effective','expires','premium']:['name','detail'];const csv=[fields.join(','),...rows.map(r=>fields.map(k=>esc(r[k])).join(','))].join('\r\n');const url=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));const a=el('a');a.href=url;a.download='Beyond Floods - '+mode+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}
  function render(){$('close-all').classList.toggle('hidden',!expanded.size);const headers=mode==='policies'?['Customer','Location','Policy #','Effective','Expiration','Premium','Actions']:['Customer','Location'];const hr=el('tr');const keys=['name','detail','policy','effective','expires','premium'];for(const [i,h] of headers.entries()){const th=el('th');th.scope='col';const key=keys[i];if(key){const selected=sortKey===key;th.setAttribute('aria-sort',selected?(sortDirection===1?'ascending':'descending'):'none');const b=btn(h+' '+(selected?(sortDirection===1?'▲':'▼'):'↕'),()=>{sortDirection=sortKey===key?-sortDirection:1;sortKey=key;render();$('thead').querySelector('[data-sort="'+key+'"]')?.focus();});b.className='sort';b.dataset.sort=key;b.title='Sort by '+h+' within active and inactive groups';th.append(b);}else th.textContent=h;hr.append(th);}$('thead').replaceChildren(hr);$('tbody').replaceChildren();const filtered=visibleRecords();for(const r of filtered){const tr=el('tr');if(mode==='policies'&&r.inactive)tr.classList.add('inactive');if(mode==='policies'&&expanded.has(r.policy))tr.classList.add('expanded');const name=el('td');const href=mode==='policies'?r.customer:r.href;if(href){const a=link(r.name,href);a.classList.remove('btn');a.classList.add('customerlink');name.append(a);}else name.textContent=r.name;if(mode==='policies'&&r.inactive)name.append(el('small','Inactive','inactive-label'));tr.append(name);if(mode==='policies'){tr.append(el('td',r.detail||'—'));const cell=el('td');const b=btn(r.policy,()=>searchPolicy(r.policy));b.className='textlink'+(!isBF?' external':'');if(!isBF)b.title='Open carrier search in new tab';cell.append(b);tr.append(cell);for(const v of [r.effective,r.expires,r.premium])tr.append(el('td',v||'—'));}else tr.append(el('td',r.detail||'—'));const td=el('td');if(mode==='policies'){if(r.href)td.append(link('Billing',r.href));const open=expanded.has(r.policy);const action=isBF?btn(open?'Close Terms':'Policy / Files',()=>searchPolicy(r.policy)):externalButton('Policy / Files',()=>searchPolicy(r.policy));action.classList.add(open?'policy-close':'policy-open');if(isBF)action.setAttribute('aria-expanded',String(open));td.append(action);tr.append(td);}$('tbody').append(tr);if(mode==='policies'&&expanded.has(r.policy))$('tbody').append(showTerms(r,headers.length));}if(!filtered.length){const tr=el('tr');const td=el('td',records.length?'No matching records.':'No records loaded.');td.colSpan=headers.length;tr.append(td);$('tbody').append(tr);}}
  function stop(){generation++;if(req){try{req.abort();}catch{}req=null;}$('cancel').disabled=true;$('refresh').disabled=false;}
  function entityKey(href){try{const u=new URL(href);return [...u.searchParams].find(([k])=>k.toLowerCase()==='entityid')?.[1]||'';}catch{return '';}}
  function locationShort(value){return formatLocation(value).replace(/\b(\d{5})-\d{4}\b/g,'$1');}
  function mergeLocations(list,people){const byId=new Map();for(const c of people){const id=entityKey(c.href);if(id)byId.set(id,locationShort(c.detail));}return list.map(r=>({...r,detail:byId.get(entityKey(r.customer))||''}));}
  function loadLocations(base,thisGen,message){
    const url=base+'/Apps/EntityList.aspx?EntityType=PHR';
    status(message+' · Loading locations…');$('cancel').disabled=false;$('refresh').disabled=true;
    const finish=(error,people)=>{if(thisGen!==generation)return;req=null;$('cancel').disabled=true;$('refresh').disabled=false;if(error){status(message+' · Locations unavailable: '+error);return;}records=mergeLocations(records,people);cache.set('policies',{records,time:Date.now()});render();const missing=records.filter(r=>!r.detail).length;status(message+(missing?' · '+missing+' location(s) unavailable':' · Locations loaded'));};
    try{req=GM_xmlhttpRequest({method:'GET',url,timeout:90000,onload:r=>{if(thisGen!==generation)return;try{if(r.status!==200)throw Error('HTTP '+r.status);const d=new DOMParser().parseFromString(r.responseText,'text/html');if(!safeLink(r.finalUrl||url,base,['/apps/entitylist.aspx'])||!/BeyondFloods/i.test(d.querySelector('#hylSignOut')?.getAttribute('href')||''))throw Error('unexpected carrier page');const people=customers(d,r.finalUrl||url);if(people===null)throw Error('customer list not found');finish(null,people);}catch(e){finish(e.message);}},onerror:()=>finish('network error'),ontimeout:()=>finish('request timed out'),onabort:()=>finish('cancelled')});}catch(e){finish(e.message);}
  }
  function load(next,force=false,autoProbe=false){if(!autoProbe)clearRecovery();cancelTerms();expanded.clear();stop();const started=performance.now();if(mode!==next)records=[];mode=next;render();const cached=cache.get(mode);if(cached&&!force&&Date.now()-cached.time<120000){records=cached.records;render();status(`${records.length} records · loaded ${new Date(cached.time).toLocaleTimeString()}`);return;}const thisGen=generation;const path=mode==='policies'?'/Apps/PolicyList.aspx':'/Apps/EntityList.aspx?EntityType=PHR';const base=isBF?BILL:location.origin;const url=base+path;const parse=mode==='policies'?policies:customers;
    const accept=(doc,finalUrl)=>{if(!safeLink(finalUrl,base,[path.split('?')[0].toLowerCase()])||! /BeyondFloods/i.test(doc.querySelector('#hylSignOut')?.getAttribute('href')||''))throw Error('BillitNow session not available or unexpected page. Open Billing using the carrier menu, then retry.');const found=parse(doc,finalUrl);if(found===null)throw Error('Expected list not found. Use Original Policy List.');endAuto();records=found;cache.set(mode,{records,time:Date.now()});render();const message=`${records.length} records loaded · ${new Date().toLocaleTimeString()} · current returned page only · ${((performance.now()-started)/1000).toFixed(1)} sec`;loadLocations(base,thisGen,message);};
    if(!force&&!isBF&&location.pathname.toLowerCase()===path.split('?')[0].toLowerCase()){try{accept(document,location.href);return;}catch{}}
    status(autoProbe?'Connecting to BillitNow automatically…':'Loading '+mode+' from BillitNow… You can cancel if the site is slow.');$('cancel').disabled=false;$('refresh').disabled=true;
    const finish=()=>{if(thisGen!==generation)return false;req=null;$('cancel').disabled=true;$('refresh').disabled=false;return true;};
    try{req=GM_xmlhttpRequest({method:'GET',url,timeout:autoProbe?Math.max(1,Math.min(8000,autoDeadline-Date.now())):15000,onload:r=>{if(!finish())return;try{if(r.status!==200)throw Error('BillitNow returned HTTP '+r.status);accept(new DOMParser().parseFromString(r.responseText,'text/html'),r.finalUrl||url);}catch(e){connectionFailure(e.message);}},onerror:()=>{if(finish())connectionFailure('Could not reach BillitNow.');},ontimeout:()=>{if(finish())connectionFailure('BillitNow did not respond in time.');},onabort:()=>{if(finish())status('Loading cancelled.');}});}catch(e){if(finish())connectionFailure(e.message);}}
  $('close-all').onclick=closeAllTerms;$('nav').append(btn('Export CSV',exportCSV));$('filter').oninput=render;$('policy-filter').onchange=render;$('refresh').onclick=()=>load(mode,true);$('cancel').onclick=()=>{clearRecovery();stop();status(records.length?'Loading cancelled. Existing policy records retained; click Refresh to retry.':'Loading cancelled. Click Refresh to retry.');};
  dashboardAnchor.prepend(panel);
  window.addEventListener('pagehide',()=>{clearRecovery();stop();cancelTerms();termCache.clear();cachedSearchForm=null;expanded.clear();cache.clear();records=[];});window.addEventListener('pageshow',e=>{if(e.persisted){render();status('Page restored. Click Refresh to load current records.');}});
  if(isBF&&location.hash.startsWith('#mci-policy=')){const p=decodeURIComponent(location.hash.slice(12));if(/^\d[\d-]+$/.test(p)){history.replaceState(null,'',location.pathname+location.search);const f=searchForm(document);const k=f&&[...f.querySelectorAll('input[name$=".ParameterName"]')].find(x=>x.value==='NatGenPolicyNumber');const field=k&&f.elements.namedItem(k.name.replace('.ParameterName','.ParameterValue'));if(field){field.value=p;document.querySelector('#agentSearchButton')?.click();$('original').click();return;}}}
  load('policies');
})();