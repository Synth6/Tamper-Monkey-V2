// ==UserScript==
// @name         MCI - QQ Business Contacts Enhanced
// @namespace    MCI
// @version      1.0.1
// @description  Read-only, searchable carrier business contacts with department and specialty, all pages, native QQ contact opening, CSV/vCard export and PDF-ready directory.
// @match        https://app.qqcatalyst.com/Contacts/Carrier/Details/*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/MCI_QQ_Business_Contacts_Enhanced.user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/MCI_QQ_Business_Contacts_Enhanced.user.js
// ==/UserScript==
(() => {
  'use strict';

  const ROOT='[data-sectionkey="BusinessContacts"]';
  const section=()=>document.querySelector(ROOT);
  const form=()=>section()?.querySelector('form#BusinessContacts');
  const nativeList=()=>form()?.querySelector('.BusinessContactsListContainer');
  const nativePaging=()=>form()?.querySelector('.section-list-paging');
  const nativeDetail=()=>form()?.querySelector('.BusinessContactsDetailContainer');
  const visible=e=>!!e&&!!e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
  const text=v=>String(v??'').trim();
  const positiveId=v=>/^\d+$/.test(String(v??''))&&Number(v)>0;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const collator=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});
  const API_ROOT='/Contacts/Carrier';
  function detectCarrier(){
    const match=location.pathname.match(/^\/Contacts\/Carrier\/Details\/(\d+)\/?$/i);
    const title=document.title.match(/^(.+?)\s+-\s+Carrier\s*\|/i);
    return match&&title&&positiveId(match[1])&&form()?{id:match[1],name:title[1].trim()}:null;
  }
  let carrier=null, toolbar, view, toggle, search, departmentFilter, refreshBtn, status, table, tbody, sortButtons, exportScope, exportFormat, exportBtn;
  let display=false, loading=false, opening=false, data=[], expectedCount=null, listMismatch=false;
  let activeController=null, generation=0, sort={key:'name',dir:1};
  function targetOK(){
    const current=detectCarrier();
    return !!carrier&&!!current&&carrier.id===current.id&&carrier.name===current.name&&toolbar?.isConnected;
  }
  function nativeCount(){
    const value=text(section()?.querySelector('.h2Total')?.textContent);
    const m=value.match(/\d+/);
    return m?Number(m[0]):visible(form()?.querySelector('.no-items-section'))?0:null;
  }
  function checkTarget(){
    if(!targetOK())throw Error('Carrier record changed. Reload QQ before using Enhanced View.');
  }

  // Both requests use QQ's normal same-origin read-only endpoints; no save, update or delete requests.
  class RequestError extends Error {constructor(message,fatal=false){super(message);this.fatal=fatal;}}
  async function post(path, body, type, signal) {
    checkTarget();
    if(signal.aborted)throw new DOMException('Cancelled','AbortError');
    const timer=new AbortController();
    const cancel=()=>timer.abort();
    signal.addEventListener('abort',cancel,{once:true});
    const timeout=setTimeout(cancel,16000);
    try{
      const response=await fetch(API_ROOT+path,{
        method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':type,'X-Requested-With':'XMLHttpRequest','Accept':'application/json, text/javascript, */*; q=0.01'},
        body,signal:timer.signal
      });
      if(!response.ok)throw new RequestError('QQ returned HTTP '+response.status,[401,403,429].includes(response.status));
      let result;
      try{result=await response.json();if(typeof result==='string')result=JSON.parse(result);}
      catch{throw new RequestError('QQ did not return JSON. Your session may have expired.',true);}
      if(signal.aborted)throw new DOMException('Cancelled','AbortError');
      checkTarget();
      return result;
    }catch(e){
      if(signal.aborted)throw new DOMException('Cancelled','AbortError');
      if(e.name==='AbortError')throw new RequestError('QQ request timed out.');
      throw e;
    }finally{clearTimeout(timeout);signal.removeEventListener('abort',cancel);}
  }
  function dropdownBody(id){
    return new URLSearchParams({listToServer:JSON.stringify([{listName:'BusinessContactListForCombo',listParams:Number(id),Parameters:[]}])});
  }
  function detailBody(parentId,id){
    return JSON.stringify({sectionName:'BusinessContacts',sectionKey:{value:Number(id),pageId:0,LocationId:0,parentId:Number(parentId),childId:0,RequestedForChild:true,ReturnValueIsList:false,Parameters:null}});
  }
  function parseDropdown(result,parentId){
    const list=Array.isArray(result)?result.find(x=>x.listName==='BusinessContactListForCombo'&&String(x.listParams)===String(parentId)):null;
    if(!list||!Array.isArray(list.listData))throw new RequestError('QQ returned an unexpected business contact list.',true);
    const seen=new Set(),items=[];
    for(const item of list.listData){
      const id=String(item.ID??'');
      if(!positiveId(id)||seen.has(id))continue;
      seen.add(id);items.push({id,name:text(item.Name)||'Unnamed contact'});
    }
    return items;
  }
  function normalizePhone(value){
    const original=text(value);
    const cleaned=original.replace(/_/g,'').trim();
    const n=cleaned.replace(/\D/g,'');
    if(n.length===10)return '('+n.slice(0,3)+') '+n.slice(3,6)+'-'+n.slice(6);
    if(n.length===11&&n[0]==='1')return '+1 ('+n.slice(1,4)+') '+n.slice(4,7)+'-'+n.slice(7);
    // QQ stores numbers with padded underscores; retain an actual extension if present.
    if(/^\d{10,}$/.test(cleaned)&&n.length>10)return '('+n.slice(0,3)+') '+n.slice(3,6)+'-'+n.slice(6,10)+' ext '+n.slice(10);
    return cleaned;
  }
  function pickContact(entries,format){
    if(!Array.isArray(entries))return {display:'',values:[],entries:[]};
    const values=entries.filter(e=>text(e.Value)).sort((a,b)=>Number(!!b.IsPrimary)-Number(!!a.IsPrimary));
    const details=values.map(e=>({value:format(e.Value),category:text(e.Category),primary:!!e.IsPrimary})).filter(e=>e.value);
    return {display:details[0]?.value||'',values:details.map(e=>e.value),entries:details};
  }
  function parseDetail(result,parentId,item){
    const d=result?.Data;
    if(!d||String(d.ServerID)!==String(item.id)||String(d.BusinessID??d.EntityID)!==String(parentId))
      throw new RequestError('QQ returned a different contact or carrier.');
    if(text(result.ErrorMessage)||text(d.ErrorMessage))throw new RequestError('QQ returned a contact retrieval error.');
    const phone=pickContact(d.Phones,normalizePhone);
    const email=pickContact(d.Emails,text);
    return {id:String(item.id),name:[d.FirstName,d.MiddleName,d.LastName].map(text).filter(Boolean).join(' ')||item.name,
      first:text(d.FirstName),middle:text(d.MiddleName),last:text(d.LastName),nickname:text(d.Nickname),comments:text(d.Comments)||text(d.Notes),department:text(d.Department),title:text(d.Title),phone:phone.display,email:email.display,phones:phone.values,emails:email.values,phoneEntries:phone.entries,emailEntries:email.entries,error:'',state:'ready'};
  }
  function basicRow(item){
    return {id:item.id,name:item.name,department:'',title:'',phone:'',email:'',phones:[],emails:[],state:'pending',error:''};
  }
  function listStatus(){
    if(!display||loading)return;
    const ready=data.filter(r=>r.state==='ready').length,failed=data.filter(r=>r.state==='failed').length;
    const filtered=filteredRows().length;
    const msg=[filtered+' of '+data.length+' contacts'];
    if(failed)msg.push(failed+' details unavailable');
    if(listMismatch)msg.push('QQ reported '+expectedCount+' contacts; list returned '+data.length);
    if(data.length&&ready!==data.length&&!failed)msg.push(ready+' details loaded');
    status.textContent=msg.join(' · ');
  }
  function populateDepartments(){
    const previous=departmentFilter.value;
    const departments=[...new Set(data.filter(r=>r.state==='ready'&&r.department).map(r=>r.department))].sort(collator.compare);
    departmentFilter.replaceChildren(new Option('All departments',''));
    for(const name of departments)departmentFilter.add(new Option(name,'dept:'+name));
    if(data.some(r=>r.state==='ready'&&!r.department))departmentFilter.add(new Option('No department entered','none'));
    if(data.some(r=>r.state==='failed'))departmentFilter.add(new Option('Department unavailable','failed'));
    if([...departmentFilter.options].some(o=>o.value===previous))departmentFilter.value=previous;
  }
  function filteredRows(){
    const q=text(search?.value).toLowerCase(),dep=departmentFilter?.value||'';
    const filtered=data.filter(r=>{
      if(dep==='none'&&(r.state!=='ready'||r.department))return false;
      if(dep==='failed'&&r.state!=='failed')return false;
      if(dep.startsWith('dept:')&&(r.state!=='ready'||r.department!==dep.slice(5)))return false;
      if(!q)return true;
      return [r.name,r.department,r.title,r.phone,r.email,...r.phones,...r.emails].join(' ').toLowerCase().includes(q);
    });
    return filtered.sort((a,b)=>{
      const av=text(a[sort.key]),bv=text(b[sort.key]);
      if(!av&&bv)return 1;if(av&&!bv)return -1;
      return sort.dir*collator.compare(av,bv)||collator.compare(a.name,b.name)||collator.compare(a.id,b.id);
    });
  }
  const addCell=(tr,value,title=value)=>{const td=tr.insertCell();td.textContent=value;td.title=title;return td;};
  function render(){
    if(!tbody||!display)return;
    populateDepartments();
    const rows=filteredRows(),frag=document.createDocumentFragment();
    tbody.replaceChildren();
    for(const r of rows){
      const tr=document.createElement('tr');
      const nameCell=tr.insertCell(),button=document.createElement('button');
      button.type='button';button.className='mci-bce-contact';button.textContent=r.name;button.title='Open this contact in QQ';button.disabled=opening||loading;
      button.addEventListener('click',()=>openNative(r.id));nameCell.append(button);
      const department=r.state==='pending'?'Loading…':r.state==='failed'?'Unavailable':r.department||'—';
      const deptCell=addCell(tr,department,r.error||r.department||'No department entered');
      if(r.state!=='ready')deptCell.classList.add('mci-bce-muted');
      addCell(tr,r.title||'—',r.title);
      const phoneCell=addCell(tr,r.phone||'—',r.phones.join('\n'));
      if(r.phone){
        const a=document.createElement('a'),n=r.phone.replace(/\D/g,'');
        a.href='tel:'+n.slice(0,n.length===11&&n[0]==='1'?11:10);a.textContent=r.phone;a.title=r.phones.join('\n');phoneCell.replaceChildren(a);
      }
      const emailCell=addCell(tr,r.email||'—',r.emails.join('\n'));
      if(r.email&&/^[^\s@]+@[^\s@]+$/.test(r.email)){
        const a=document.createElement('a');a.href='mailto:'+encodeURIComponent(r.email).replace(/%40/g,'@');a.textContent=r.email;a.title=r.emails.join('\n');emailCell.replaceChildren(a);
      }
      frag.append(tr);
    }
    if(!rows.length){const tr=document.createElement('tr'),td=tr.insertCell();td.colSpan=5;td.className='mci-bce-empty';td.textContent=loading?'Loading business contacts…':data.length?'No matching contacts.':'No business contacts found.';frag.append(tr);}
    tbody.append(frag);
    for(const b of sortButtons){
      const selected=b.dataset.sort===sort.key;
      b.textContent=b.dataset.label+(selected?(sort.dir===1?' ▲':' ▼'):'');
      b.parentElement.setAttribute('aria-sort',selected?(sort.dir===1?'ascending':'descending'):'none');
    }
    refreshBtn.disabled=opening||loading;
    exportBtn.disabled=opening||loading||!data.some(r=>r.state==='ready');
    exportScope.disabled=exportFormat.disabled=loading||opening;
    listStatus();
  }
  function restoreNative(message=''){
    generation++;
    activeController?.abort();activeController=null;loading=false;display=false;
    form()?.classList.remove('mci-bce-native-hidden');
    if(view)view.hidden=true;
    if(toggle){toggle.textContent='Enhanced View';toggle.setAttribute('aria-expanded','false');toggle.title=message||'Show departments and all carrier contacts';}
    if(toolbar)toolbar.querySelector('[data-mci-bce-message]').textContent=message;
  }
  async function loadAll(){
    if(!display||!targetOK())return;
    const token=++generation;
    activeController?.abort();
    const controller=new AbortController();activeController=controller;
    const live=()=>token===generation&&display&&targetOK()&&!controller.signal.aborted;
    loading=true;data=[];listMismatch=false;expectedCount=nativeCount();
    render();status.textContent='Retrieving contact list…';
    let fatalMessage='';
    try{
      const raw=await post('/GetDropDownList',dropdownBody(carrier.id),'application/x-www-form-urlencoded; charset=UTF-8',controller.signal);
      if(!live())return;
      let items=parseDropdown(raw,carrier.id);
      listMismatch=expectedCount!==null&&items.length!==expectedCount;
      // Contacts are fetched only when explicitly opening or refreshing this view.
      // For a very large directory, ask before making hundreds of detail requests.
      if(items.length>250&&!confirm('QQ returned '+items.length+' business contacts. Retrieving every department may take a few minutes. Continue?')){
        loading=false;render();status.textContent='Large directory load cancelled. Use Refresh to try again.';return;
      }
      data=items.map(basicRow);render();
      let next=0,complete=0;
      status.textContent='Loading departments: 0 / '+items.length;
      async function worker(){
        while(live()&&!fatalMessage){
          const i=next++;if(i>=items.length)return;
          try{
            const result=await post('/GetTheSectionData/BusinessContacts',detailBody(carrier.id,items[i].id),'application/json; charset=UTF-8',controller.signal);
            if(!live())return;
            data[i]=parseDetail(result,carrier.id,items[i]);
          }catch(e){
            if(!live())return;
            data[i]={...basicRow(items[i]),state:'failed',error:e.message};
            if(e.fatal)fatalMessage=e.message;
          }
          complete++;
          if(complete%3===0||complete===items.length||fatalMessage)render();
          status.textContent='Loading departments: '+complete+' / '+items.length;
          await sleep(180);
        }
      }
      await Promise.all([worker(),worker(),worker()]);
      if(!live())return;
      if(fatalMessage){
        for(let i=0;i<data.length;i++)if(data[i].state==='pending')data[i]={...data[i],state:'failed',error:'Not requested after QQ stopped responding: '+fatalMessage};
      }
      loading=false;render();
      if(fatalMessage)status.textContent+=' · '+fatalMessage+' — use Refresh to retry manually.';
    }catch(e){
      if(!live())return;
      loading=false;render();
      status.textContent='Unable to load enhanced contacts: '+e.message;
    }finally{if(token===generation){loading=false;activeController=null;refreshBtn.disabled=opening;}}
  }
  function showEnhanced(){
    if(!targetOK())return;
    if(visible(nativeDetail())){toolbar.querySelector('[data-mci-bce-message]').textContent='Return to the QQ contact list first.';return;}
    display=true;
    form().classList.add('mci-bce-native-hidden');
    view.hidden=false;toggle.textContent='QQ List';toggle.setAttribute('aria-expanded','true');
    toolbar.querySelector('[data-mci-bce-message]').textContent='';
    loadAll();
  }

  // Use native QQ pagination and native row click when a user chooses a contact.
  // No edit mode, save, delete, or direct navigation to an unverified contact.
  function nativePage(){
    const spans=[...(nativePaging()?.querySelectorAll('.current')||[])];
    const n=spans.map(e=>text(e.textContent)).find(v=>/^\d+$/.test(v));
    return n?Number(n):1;
  }
  const nativeRows=()=>[...(nativeList()?.querySelectorAll('.click-to-edit-after[data-serverid]')||[])];
  function nativeRow(id){return nativeRows().find(e=>e.dataset.serverid===String(id)&&e.dataset.parentid===carrier?.id);}
  const fingerprint=()=>nativeRows().map(e=>e.dataset.serverid).join(',');
  async function waitNative(fn,timeout=12000){
    const deadline=Date.now()+timeout;
    while(Date.now()<deadline){
      checkTarget();
      const v=fn();if(v)return v;
      await sleep(120);
    }
    throw Error('QQ did not finish navigating. Use the native list to open the contact.');
  }
  async function turnPage(link,desired){
    const previous=nativePage(),before=fingerprint();
    if(!visible(link))return false;
    link.click();
    await waitNative(()=>nativePage()!==previous&&(!desired||nativePage()===desired)&&fingerprint()!==before&&nativeRows().length>0&&!visible(form()?.querySelector('.section-loading')));
    return true;
  }
  async function openNative(id){
    if(opening||loading||!targetOK())return;
    opening=true;restoreNative('Opening selected contact…');
    try{
      if(visible(nativeDetail()))throw Error('A contact form is already open. Return to the list first.');
      await waitNative(()=>visible(nativeList())&&nativeRows().length>0);
      let row=nativeRow(id);
      if(!row&&nativePage()>1){
        const first=[...(nativePaging()?.querySelectorAll('a')||[])].find(a=>text(a.textContent)==='1');
        if(first)await turnPage(first,1);
        else{
          let guard=0;
          while(nativePage()>1&&guard++<100){
            const prev=nativePaging()?.querySelector('a.prevPage');if(!await turnPage(prev,nativePage()-1))break;
          }
        }
        row=nativeRow(id);
      }
      let limit=0;
      while(!row&&limit++<100){
        const nextLink=nativePaging()?.querySelector('a.nextPage, a.next');
        const numbered=[...(nativePaging()?.querySelectorAll('a')||[])].find(a=>text(a.textContent)===String(nativePage()+1));
        if(!await turnPage(nextLink||numbered,nativePage()+1))break;
        row=nativeRow(id);
      }
      if(!row||!visible(row))throw Error('Contact could not be found in the native list.');
      checkTarget();row.click();
      toolbar.querySelector('[data-mci-bce-message]').textContent='';
    }catch(e){toolbar.querySelector('[data-mci-bce-message]').textContent=e.message;}
    finally{opening=false;}
  }

  // All exports operate exclusively on the already-retrieved, verified rows.
  const fileSlug=value=>text(value).replace(/[<>:"/\\|?*\x00-\x1F]/g,'_').replace(/\s+/g,'_').replace(/^[._]+|[._]+$/g,'').slice(0,120)||'Carrier';
  const stamp=()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');};
  function downloadFile(filename,contents,type){
    const url=URL.createObjectURL(new Blob([contents],{type}));
    const a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  const csvCell=value=>{
    let s=String(value??'');
    // Prevent spreadsheet formula injection from free-form fields; valid +1 numbers are preserved.
    if(/^\s*[=+\-@\t\r]/.test(s)&&!/^\+\d[\d(). \-]*(?:\s+ext\s+\d+)?$/i.test(s))s="'"+s;
    return '"'+s.replace(/"/g,'""')+'"';
  };
  const csvText=rows=>'\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
  const phoneType=e=>{
    const label=text(e.category).toLowerCase();
    if(label.includes('fax'))return 'Work Fax';
    if(label.includes('cell')||label.includes('mobile'))return 'Mobile';
    if(label.includes('home'))return 'Home';
    if(label.includes('work')||label.includes('business'))return 'Work';
    return 'Other';
  };
  const emailType=e=>/professional|work|business/.test(text(e.category).toLowerCase())?'Work':/personal|home/.test(text(e.category).toLowerCase())?'Home':'Other';
  function qqCSV(rows,target){
    const maxPhone=Math.max(1,...rows.map(r=>r.phoneEntries.length)),maxEmail=Math.max(1,...rows.map(r=>r.emailEntries.length));
    const header=['First Name','Middle Name','Last Name','Title','Department','Phone','Email','Comments','Nickname','Carrier','QQ Contact ID'];
    for(let i=2;i<=maxPhone;i++)header.push('Phone '+i);
    for(let i=2;i<=maxEmail;i++)header.push('Email '+i);
    return csvText([header,...rows.map(r=>{
      const v=[r.first,r.middle,r.last,r.title,r.department,r.phone,r.email,r.comments,r.nickname,target.name,r.id];
      for(let i=1;i<maxPhone;i++)v.push(r.phoneEntries[i]?.value||'');
      for(let i=1;i<maxEmail;i++)v.push(r.emailEntries[i]?.value||'');
      return v;
    })]);
  }
  function googleCSV(rows,target){
    const maxPhone=Math.max(1,...rows.map(r=>r.phoneEntries.length)),maxEmail=Math.max(1,...rows.map(r=>r.emailEntries.length));
    const header=['First Name','Middle Name','Last Name','Nickname','File as','Organization Name','Organization Title','Organization Department','Notes','Labels'];
    for(let i=1;i<=maxEmail;i++)header.push('Email '+i+' - Label','Email '+i+' - Value');
    for(let i=1;i<=maxPhone;i++)header.push('Phone '+i+' - Label','Phone '+i+' - Value');
    return csvText([header,...rows.map(r=>{
      const v=[r.first,r.middle,r.last,r.nickname,target.name+' - '+r.name,target.name,r.title,r.department,r.comments,target.name+' Business Contacts'];
      for(let i=0;i<maxEmail;i++){const e=r.emailEntries[i];v.push(e?emailType(e):'',e?.value||'');}
      for(let i=0;i<maxPhone;i++){const e=r.phoneEntries[i];v.push(e?phoneType(e):'',e?.value||'');}
      return v;
    })]);
  }
  const vcEscape=v=>String(v??'').replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,');
  function foldVCard(line){
    const encoder=new TextEncoder();let part='',length=0,out=[];
    for(const ch of line){
      const n=encoder.encode(ch).length;
      if(length+n>75){out.push(part);part=' ';length=1;}
      part+=ch;length+=n;
    }
    out.push(part);return out.join('\r\n');
  }
  function vCard(rows,target){
    const contactTypes={'Work Fax':'WORK,FAX','Mobile':'CELL','Work':'WORK,VOICE','Home':'HOME,VOICE','Other':'VOICE'};
    const mailTypes={'Work':'WORK','Home':'HOME','Other':'INTERNET'};
    const chunks=rows.map(r=>{
      const items=['BEGIN:VCARD','VERSION:3.0','FN:'+vcEscape(r.name),'N:'+([r.last,r.first,r.middle,'',''].map(vcEscape).join(';')),'ORG:'+vcEscape(target.name)+';'+vcEscape(r.department)];
      if(r.title)items.push('TITLE:'+vcEscape(r.title));
      if(r.nickname)items.push('NICKNAME:'+vcEscape(r.nickname));
      if(r.comments)items.push('NOTE:'+vcEscape(r.comments));
      for(const p of r.phoneEntries)items.push('TEL;TYPE='+contactTypes[phoneType(p)]+(p.primary?',PREF':'')+':'+vcEscape(p.value));
      for(const e of r.emailEntries)items.push('EMAIL;TYPE='+mailTypes[emailType(e)]+(e.primary?',PREF':'')+':'+vcEscape(e.value));
      items.push('END:VCARD');return items.map(foldVCard).join('\r\n');
    });
    return chunks.join('\r\n')+'\r\n';
  }
  const htmlEscape=v=>String(v??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  function printHTML(rows,target,scope,warnings){
    const groups=new Map();
    for(const r of rows){
      const key=r.department||'No department entered';
      if(!groups.has(key))groups.set(key,[]);groups.get(key).push(r);
    }
    const contents=[...groups.entries()].sort((a,b)=>collator.compare(a[0],b[0])).map(([dep,group])=>{
      const list=group.slice().sort((a,b)=>collator.compare(a.name,b.name)).map(r=>{
        const phones=r.phoneEntries.map(p=>htmlEscape(p.value)+(p.category?' <span class="type">'+htmlEscape(p.category)+'</span>':'')).join('<br>')||'—';
        const emails=r.emailEntries.map(e=>htmlEscape(e.value)+(e.category?' <span class="type">'+htmlEscape(e.category)+'</span>':'')).join('<br>')||'—';
        return '<tr><td class="person">'+htmlEscape(r.name)+'</td><td>'+htmlEscape(r.title||'—')+'</td><td>'+phones+'</td><td>'+emails+'</td></tr>';
      }).join('');
      return '<section><h2>'+htmlEscape(dep)+' <span>'+group.length+'</span></h2><table><colgroup><col style="width:23%"><col style="width:19%"><col style="width:23%"><col style="width:35%"></colgroup><thead><tr><th>Name</th><th>Title</th><th>Phone</th><th>Email</th></tr></thead><tbody>'+list+'</tbody></table></section>';
    }).join('');
    const meta=rows.length+' contact'+(rows.length===1?'':'s')+' · '+(scope==='filtered'?'Filtered results':'All contacts')+' · '+new Date().toLocaleDateString();
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>'+htmlEscape(target.name)+' - Business Contacts</title><style>'+
      '@page{size:letter portrait;margin:.55in}*{box-sizing:border-box}body{font:11px Arial,sans-serif;color:#222;margin:0 auto;max-width:8.5in;padding:20px}'+
      'header{border-bottom:2px solid #345e45;padding-bottom:9px;margin-bottom:16px}h1{font-size:23px;margin:0 0 3px;line-height:1.15;color:#284e38}.subtitle{font-size:14px;font-weight:bold;margin:4px 0}.meta{color:#666;margin-top:5px;font-size:10px}'+
      'section{margin:0 0 13px}h2{font-size:13px;color:#345e45;margin:0 0 5px;break-after:avoid;page-break-after:avoid}h2 span{font-size:10px;font-weight:normal;color:#777;margin-left:6px}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:10px}thead{display:table-header-group}th{text-align:left;background:#e6ede7;border-bottom:1px solid #9daf9f;padding:5px 4px;color:#263f2c}td{vertical-align:top;border-bottom:1px solid #d9ded9;padding:6px 4px;overflow-wrap:anywhere}tr{break-inside:avoid;page-break-inside:avoid}.person{font-weight:bold}.type{font-size:8px;color:#657067}.warning{padding:7px 9px;background:#fff6d9;border:1px solid #d9b86b;margin-bottom:12px}.actions{display:flex;justify-content:flex-end;margin-bottom:12px}.actions button{font:13px Arial;padding:7px 12px;color:#fff;border:0;border-radius:4px;background:#345e45;cursor:pointer}'+
      '@media print{body{max-width:none;padding:0} .actions{display:none}th{-webkit-print-color-adjust:exact;print-color-adjust:exact}section h2{break-after:avoid;page-break-after:avoid}}'+
      '</style></head><body><div class="actions"><button id="print" type="button">Print / Save PDF</button></div><header><h1>'+htmlEscape(target.name)+'</h1><div class="subtitle">Business Contact Directory</div><div class="meta">'+htmlEscape(meta)+'</div></header>'+
      (warnings.length?'<p class="warning">'+htmlEscape(warnings.join(' · '))+'</p>':'')+contents+'</body></html>';
  }
  function exportSelected(){
    if(!display||loading||opening||!targetOK())return;
    const scope=exportScope.value, format=exportFormat.value;
    const selected=scope==='filtered'?filteredRows():data.slice();
    const rows=selected.filter(r=>r.state==='ready');
    if(!rows.length){status.textContent='There are no verified contacts in the selected export scope.';return;}
    const missing=selected.length-rows.length;
    const warnings=[];
    if(missing)warnings.push(missing+' contact'+(missing===1?' was':'s were')+' unavailable and excluded');
    if(listMismatch)warnings.push('QQ reported '+expectedCount+' contacts but returned '+data.length);
    if(warnings.length&&!confirm(warnings.join('. ')+'. Export only the '+rows.length+' verified contacts?'))return;
    const base=fileSlug(carrier.name)+'_Business_Contacts_'+stamp()+(scope==='filtered'?'_Filtered':'');
    if(format==='pdf'){
      const popup=window.open('','_blank');
      if(!popup){status.textContent='Print preview was blocked. Allow popups for QQ and try again.';return;}
      popup.opener=null;popup.document.open();popup.document.write(printHTML(rows,carrier,scope,warnings));popup.document.close();
      popup.document.getElementById('print').addEventListener('click',()=>popup.print());
      popup.focus();status.textContent='PDF-ready directory opened. Choose Print / Save PDF.';
    }else{
      if(format==='qq')downloadFile(base+'_QQ.csv',qqCSV(rows,carrier),'text/csv;charset=utf-8');
      else if(format==='google')downloadFile(base+'_Google.csv',googleCSV(rows,carrier),'text/csv;charset=utf-8');
      else if(format==='vcf')downloadFile(base+'.vcf',vCard(rows,carrier),'text/vcard;charset=utf-8');
      status.textContent='Exported '+rows.length+' verified contacts'+(warnings.length?' — partial export':'')+'.';
    }
  }
  function mount(){
    if(document.getElementById('mci-bce-toolbar'))return true;
    carrier=detectCarrier();if(!carrier)return false;
    const container=section(),header=container.querySelector('h2'),f=form();
    if(!header||!f||!nativeList())return false;
    const css=document.createElement('style');css.id='mci-bce-css';
    css.textContent=`
      #mci-bce-toolbar{display:inline-flex;align-items:center;gap:6px;margin-left:8px;font:11px Arial,sans-serif;vertical-align:middle}
      #mci-bce-toolbar button,#mci-bce-view button,#mci-bce-view input,#mci-bce-view select{font:12px Arial,sans-serif;box-sizing:border-box}
      #mci-bce-toolbar button,#mci-bce-view button:not(.mci-bce-contact){border:1px solid #8ea68e;background:#f8faf8;color:#294b30;border-radius:3px;padding:4px 8px;cursor:pointer}
      #mci-bce-toolbar button:hover,#mci-bce-view button:not(.mci-bce-contact):hover{background:#e7f0e7}
      #mci-bce-toolbar [data-mci-bce-message]{font-weight:normal;color:#906400;max-width:260px;white-space:normal}
      #BusinessContacts.mci-bce-native-hidden > .BusinessContactsListContainer,#BusinessContacts.mci-bce-native-hidden > .section-list-paging,#BusinessContacts.mci-bce-native-hidden > .no-items-section{display:none!important}
      #mci-bce-view{box-sizing:border-box;border:1px solid #bbb;background:#fff;font:12px Arial,sans-serif;color:#242424;margin-top:0;min-width:0}
      #mci-bce-view[hidden]{display:none!important}
      #mci-bce-view .mci-bce-tools{display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding:7px;background:#f2f3f2;border-bottom:1px solid #ccc}
      #mci-bce-view input[type=search]{flex:1;min-width:135px;padding:5px;border:1px solid #aaa;border-radius:3px}
      #mci-bce-view select{max-width:220px;padding:4px;border:1px solid #aaa;border-radius:3px;background:white}
      #mci-bce-view .mci-bce-export{display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding:5px 7px;border-bottom:1px solid #ddd;background:#fafbfa}
      #mci-bce-view .mci-bce-export label{color:#4b514b;font-weight:bold}
      #mci-bce-view .mci-bce-export button:disabled{opacity:.5;cursor:default}
      #mci-bce-view .mci-bce-scroll{overflow:auto;max-height:540px}
      #mci-bce-view table{border-collapse:collapse;width:100%;table-layout:auto;font:12px Arial,sans-serif}
      #mci-bce-view th,#mci-bce-view td{text-align:left;padding:7px 6px;border-bottom:1px solid #ddd;vertical-align:middle;max-width:240px;overflow-wrap:anywhere}
      #mci-bce-view th{background:#e7e9e7;position:sticky;top:0;z-index:1;padding:0}
      #mci-bce-view th button{font-weight:bold!important;width:100%;border:0!important;background:transparent!important;text-align:left;padding:7px 6px!important;white-space:nowrap}
      #mci-bce-view tbody tr:nth-child(odd){background:#ededed} #mci-bce-view tbody tr:hover{background:#e1eae2}
      #mci-bce-view .mci-bce-contact{background:none;border:0;padding:0;color:#214f75;text-align:left;cursor:pointer;font-weight:normal;white-space:normal;overflow-wrap:anywhere}
      #mci-bce-view .mci-bce-contact:hover{text-decoration:underline}
      #mci-bce-view .mci-bce-contact:disabled{color:#333;cursor:default;text-decoration:none}
      #mci-bce-view a{color:#214f75;text-decoration:none}#mci-bce-view a:hover{text-decoration:underline}
      #mci-bce-view td:nth-child(2){min-width:96px} #mci-bce-view td:nth-child(4){white-space:nowrap}
      #mci-bce-view .mci-bce-muted{color:#777} #mci-bce-view .mci-bce-empty{text-align:center;padding:18px;color:#666}
      #mci-bce-view [data-bce-status]{padding:6px 8px;color:#555;border-top:1px solid #ddd;font-size:11px}
    `;
    document.head.append(css);
    toolbar=document.createElement('span');toolbar.id='mci-bce-toolbar';
    toolbar.innerHTML='<button type="button" aria-expanded="false" title="Show departments and all carrier contacts">Enhanced View</button><span data-mci-bce-message></span>';
    header.append(toolbar);toggle=toolbar.querySelector('button');
    view=document.createElement('div');view.id='mci-bce-view';view.hidden=true;
    view.innerHTML='<div class="mci-bce-tools"><input type="search" placeholder="Search contacts…" aria-label="Search business contacts"><select aria-label="Filter by department"><option value="">All departments</option></select><button type="button" data-bce-refresh>Refresh</button></div><div class="mci-bce-export"><label>Export</label><select data-bce-scope aria-label="Export scope"><option value="all">All contacts</option><option value="filtered">Filtered results</option></select><select data-bce-format aria-label="Export format"><option value="qq">QQ / Generic CSV</option><option value="google">Google Contacts CSV</option><option value="vcf">vCard (.vcf)</option><option value="pdf">Formatted PDF</option></select><button type="button" data-bce-export disabled>Export</button></div><div class="mci-bce-scroll"><table><thead><tr><th><button type="button" data-sort="name" data-label="Full Name">Full Name</button></th><th><button type="button" data-sort="department" data-label="Department">Department</button></th><th><button type="button" data-sort="title" data-label="Title">Title</button></th><th><button type="button" data-sort="phone" data-label="Phone Number">Phone Number</button></th><th><button type="button" data-sort="email" data-label="Email Address">Email Address</button></th></tr></thead><tbody></tbody></table></div><div data-bce-status role="status" aria-live="polite">Ready</div>';
    f.before(view);search=view.querySelector('input');departmentFilter=view.querySelector('select');refreshBtn=view.querySelector('[data-bce-refresh]');status=view.querySelector('[data-bce-status]');table=view.querySelector('table');tbody=table.tBodies[0];sortButtons=[...table.querySelectorAll('[data-sort]')];
    exportScope=view.querySelector('[data-bce-scope]');exportFormat=view.querySelector('[data-bce-format]');exportBtn=view.querySelector('[data-bce-export]');exportBtn.addEventListener('click',exportSelected);
    toggle.addEventListener('click',()=>{if(opening)return;display?restoreNative():showEnhanced();});
    refreshBtn.addEventListener('click',()=>{if(display&&!loading&&targetOK())loadAll();});
    search.addEventListener('input',render);departmentFilter.addEventListener('change',render);
    sortButtons.forEach(b=>b.addEventListener('click',()=>{const key=b.dataset.sort;sort={key,dir:sort.key===key?-sort.dir:1};render();}));
    // Keep the existing Add Contact and importer scripts functional. They always get the native list.
    document.addEventListener('click',e=>{
      if(!display)return;
      const node=e.target instanceof Element?e.target:null;
      if(node?.closest(ROOT+' .h2AddRecordLink')||node?.closest('#mci-qq-business-importer [data-action="test"],#mci-qq-business-importer [data-action="batch"],#mci-erie-importer [data-action="test"],#mci-erie-importer [data-action="batch"]'))restoreNative();
    },true);
    const observer=new MutationObserver(()=>{
      if(display&&(!targetOK()||visible(nativeDetail())))restoreNative();
    });
    observer.observe(container,{childList:true,subtree:true,attributes:true,attributeFilter:['style','class']});
    return true;
  }
  if(!mount()){
    const timer=setInterval(()=>{if(mount()||!/^\/Contacts\/Carrier\/Details\//i.test(location.pathname))clearInterval(timer);},500);
    setTimeout(()=>clearInterval(timer),30000);
  }
})();
