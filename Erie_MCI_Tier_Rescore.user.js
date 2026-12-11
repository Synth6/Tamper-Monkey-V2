// ==UserScript==
// @name         Erie - MCI Tier Re-Score Assistant
// @namespace    MCI.Erie.TierRescore
// @version      0.1.7
// @description  Agent autofill and local consent document conversion
// @match        https://webforms.agentexchange.com/*
// @resource     mciPdfLibrary https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js
// @resource     mciPdfWorker https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js
// @grant        GM_getResourceText
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Erie_MCI_Tier_Rescore.user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Erie_MCI_Tier_Rescore.user.js
// ==/UserScript==
(() => {
 'use strict';
 const defaults = {name:'Kathleen Willett', number:'JJ5336A01', email:'katy@middlecreekins.com', auto:false};
 const key='mci-rescore-settings-v1', limit=9_500_000;
 let settings={...defaults,...GM_getValue(key,{})};
 // Suspend automatic filling once when upgrading from the failing version.
 if(!GM_getValue('mci-rescore-safe-fill-v2',false)){settings.auto=false;GM_setValue(key,settings);GM_setValue('mci-rescore-safe-fill-v2',true);}
 const fields={name:'.mx-name-textBox1 input',number:'.mx-name-textBox2 input',email:'.mx-name-MUFPhoneNumber input'};
 let active=null;
 console.info('[MCI Re-Score] v0.1.7 loaded');
 let pdfLibrary;
 function getPdfLibrary(){
  if(pdfLibrary)return pdfLibrary;
  const source=GM_getResourceText('mciPdfLibrary');
  if(!source)throw Error('PDF library resource unavailable. Reinstall the userscript.');
  const module={exports:{}};
  new Function('module','exports',source)(module,module.exports);
  if(!module.exports.getDocument)throw Error('PDF library initialization failed.');
  return pdfLibrary=module.exports;
 }
 function fill(form, overwrite=false){
  for(const [k,selector] of Object.entries(fields)){
   const el=form.querySelector(selector); if(!el || el.disabled || el.readOnly || (!overwrite && el.value.trim())) continue;
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,settings[k]);
   el.dispatchEvent(new Event('input',{bubbles:true}));
   // Let the user naturally focus and leave each field; do not force Mendix change actions.
  }
 }
 function canvas(w,h){const c=document.createElement('canvas');c.width=w;c.height=h;return c;}
 function blobOf(c,q){return new Promise((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(Error('Image encoding failed')),'image/jpeg',q));}
 async function encode(c){
  for(let i=0;i<6;i++){
   for(const q of [.92,.82,.7,.6]){const b=await blobOf(c,q);if(b.size<=limit)return b;}
   const n=canvas(Math.round(c.width*.8),Math.round(c.height*.8)); n.getContext('2d').drawImage(c,0,0,n.width,n.height); c.width=c.height=1;c=n;
  } throw Error('Cannot fit the document below 9.5 MB. Use a shorter document.');
 }
 async function convert(file, report){
  if(/\.pdf$/i.test(file.name)||file.type==='application/pdf'){
   const pdfjsLib=getPdfLibrary();
   const workerURL=URL.createObjectURL(new Blob([GM_getResourceText('mciPdfWorker')],{type:'text/javascript'}));
   let task;
   try{
    pdfjsLib.GlobalWorkerOptions.workerSrc=workerURL;
    task=pdfjsLib.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,enableXfa:false,disableFontFace:true});
    const pdf=await task.promise;
    if(pdf.numPages>30)throw Error('More than 30 pages: please select a shorter consent PDF.');
    const sizes=[];
    for(let i=1;i<=pdf.numPages;i++){const p=await pdf.getPage(i);const v=p.getViewport({scale:1});sizes.push([v.width,v.height]);p.cleanup();}
    const maxW=Math.max(...sizes.map(s=>s[0])),totalH=sizes.reduce((a,s)=>a+s[1],0);
    const scale=Math.min(2.5,4000/maxW,30000/(totalH+12*sizes.length),Math.sqrt(45e6/(maxW*(totalH+12*sizes.length))));
    if(scale<1)throw Error('Too many pages to combine legibly. Please use a shorter consent document.');
    const widths=sizes.map(s=>Math.ceil(s[0]*scale)),heights=sizes.map(s=>Math.ceil(s[1]*scale));
    const out=canvas(Math.max(...widths),heights.reduce((a,b)=>a+b,0)+12*(pdf.numPages-1));const ctx=out.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,out.width,out.height);
    let y=0;
    for(let i=1;i<=pdf.numPages;i++){
     report(`Converting page ${i} of ${pdf.numPages}…`);const p=await pdf.getPage(i),v=p.getViewport({scale});const c=canvas(widths[i-1],heights[i-1]);
     await p.render({canvasContext:c.getContext('2d'),viewport:v,background:'white'}).promise;
     ctx.drawImage(c,Math.floor((out.width-c.width)/2),y);y+=c.height+12;c.width=c.height=1;p.cleanup();
    }
    return {blob:await encode(out),ext:'jpg',pages:pdf.numPages};
   }finally{try{if(task)await task.destroy();}finally{URL.revokeObjectURL(workerURL);}}
  }
  if(!/\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name)&&!/^image\/(png|jpeg|webp|bmp|gif)$/.test(file.type))throw Error('Choose a PDF or a supported image.');
  const bitmap=await createImageBitmap(file);
  try{
   if(file.size<=limit && /^(image\/png|image\/jpeg)$/.test(file.type))return {blob:file,ext:file.type==='image/png'?'png':'jpg',pages:1};
   const s=Math.min(1,12000/Math.max(bitmap.width,bitmap.height),Math.sqrt(45e6/(bitmap.width*bitmap.height)));
   const c=canvas(Math.max(1,Math.round(bitmap.width*s)),Math.max(1,Math.round(bitmap.height*s)));const ctx=c.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(bitmap,0,0,c.width,c.height);return {blob:await encode(c),ext:'jpg',pages:1};
  }finally{bitmap.close();}
 }
 function mount(form){
  const host=document.createElement('div');host.style.margin='12px 0 20px';const root=host.attachShadow({mode:'open'});
  root.innerHTML=`<style>
  :host{display:block;font:14px/1.45 system-ui,Segoe UI,sans-serif;color:#253447} *{box-sizing:border-box} .box{border:1px solid #b9cbdc;border-radius:9px;background:#f5f9fc;padding:14px} .row{display:flex;align-items:center;gap:8px;flex-wrap:wrap} h3{font-size:17px;margin:0;flex:1;color:#174b73} button{font:inherit;cursor:pointer;border:1px solid #a3b8c9;background:white;border-radius:5px;padding:6px 12px;color:#174b73} button.primary{background:#175783;color:white;border-color:#175783} button:disabled{opacity:.45;cursor:default} .drop{margin:12px 0;padding:20px;text-align:center;border:2px dashed #94aec3;background:white;border-radius:7px;outline-offset:2px} .drop.over{background:#dceef8} .small{font-size:12px;color:#4f6577} #status{margin:8px 0;white-space:pre-wrap} #status.error{color:#a22222} label.field{display:flex;align-items:center;gap:8px;margin:7px 0} label.field span{width:110px} input:not([type=checkbox]){font:inherit;padding:6px;border:1px solid #a3b8c9;border-radius:4px;flex:1;min-width:0} #settings{padding:10px;margin-top:10px;background:white;border:1px solid #c9d6e0;border-radius:5px} [hidden]{display:none!important} img{display:block;max-width:100%;max-height:240px;object-fit:contain;margin:auto} #previewBox{background:#e6ebef;padding:8px;margin:10px 0;overflow:auto} #previewBox.full img{max-height:none;max-width:100%} 
  button{transition:background-color .15s,border-color .15s,color .15s,box-shadow .15s,transform .1s;min-height:34px;font-weight:500}
  button:not(:disabled):hover{background:#e5f1fa;border-color:#5186af;box-shadow:0 2px 4px #174b7318}
  button:not(:disabled):active{transform:translateY(1px);box-shadow:none}
  button:focus-visible{outline:2px solid #287cb6;outline-offset:2px}
  button.primary,#fill{background:#175783;color:white;border-color:#175783}
  button.primary:not(:disabled):hover,#fill:not(:disabled):hover{background:#103e60;border-color:#103e60}
  #attach.attached{background:#17713d;color:white;border-color:#17713d;opacity:1}
  #remove{color:#a22222;border-color:#c88888;background:white} #remove:not(:disabled):hover{background:#fce8e8;border-color:#a22222}
  #gear,#saveImage,#clear,#reset,[data-z="close"]{background:#eef1f4;color:#354657;border-color:#b6c1cb}
  #gear:not(:disabled):hover,#saveImage:not(:disabled):hover,#clear:not(:disabled):hover,#reset:not(:disabled):hover,[data-z="close"]:hover{background:#dce3e9;border-color:#8799a9}
  #attachmentState{margin:8px 0;overflow-wrap:anywhere} #attachmentState.has-file{color:#17713d}
  </style>
  <div class="box"><h3>MCI | Consent Document</h3>
  <div class="drop" id="drop" tabindex="0"><strong>Drop consent PDF or image here</strong><div class="small">or click Browse · paste a screenshot here with Ctrl+V</div><button id="browse" style="margin-top:8px">Browse Files</button><input id="file" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.bmp,.gif" hidden></div>
  <div id="status" role="status">No consent document selected.</div><div id="previewBox" hidden><img id="preview" alt="Consent document preview"></div>
  <div class="row"><button id="show" disabled>Preview / Zoom</button><button id="attach" class="primary" disabled>Attach to Erie</button><button id="remove" disabled>Remove Attachment</button><button id="saveImage" disabled>Save Image</button><button id="clear" disabled>Clear</button></div>
  <div id="attachmentState" class="small" role="status"></div><div class="small" style="margin-top:8px">Review the entire document and verify policyholder consent. Erie submission remains manual. Files are converted locally.</div></div>`;
  const toolbar=document.createElement('div'); toolbar.style.margin='8px 0 16px';
  const tools=toolbar.attachShadow({mode:'open'});
  tools.innerHTML=root.querySelector('style').outerHTML+`<div class="row"><button id="fill">Fill Agent Info</button><button id="gear">⚙ Settings</button></div><div id="settings" hidden><label class="field"><span>Agent Name</span><input id="name"></label><label class="field"><span>Agent Number</span><input id="number"></label><label class="field"><span>Agent Email</span><input id="email" type="email"></label><label><input id="auto" type="checkbox"> Automatically fill blank agent fields</label><div class="row" style="margin-top:8px"><button class="primary" id="save">Save Settings</button><button id="reset">Restore Defaults</button></div></div>`;
  const $=id=>root.getElementById(id)||tools.getElementById(id); let prepared=null, url=null, busy=false, disposed=false, attachedName=null, previewDialog=null, operation="", lastNative="";
  const report=(s,err=false,ok=false)=>{$('status').textContent=s;$('status').classList.toggle('error',err);$('status').style.color=err?'#a22222':ok?'#17713d':'';};
  function refresh(){
   const current=nativeName(), manualOpen=!!document.querySelector(modalSelector);
   if(attachedName&&current.toLowerCase()!==attachedName.toLowerCase())attachedName=null;
   for(const id of ['show','saveImage','clear'])$(id).disabled=busy||!prepared;
   $('browse').disabled=busy; $('remove').disabled=busy||manualOpen||!current;
   const b=$('attach');b.disabled=busy||manualOpen||!prepared||!!attachedName;
   b.textContent=operation==='attach'?'Attaching…':attachedName?'✓ Attached to Erie':current?'Replace Attachment':'Attach to Erie';
   b.classList.toggle('attached',!!attachedName&&!busy);
   $('remove').textContent=operation==='remove'?'Removing…':'Remove Attachment';
   $('attachmentState').textContent=current?'Erie attachment: '+current:'No attachment on Erie’s form.';
   $('attachmentState').classList.toggle('has-file',!!current);
  }
  function clear(){if(previewDialog?.open)previewDialog.close();attachedName=null;prepared=null;if(url)URL.revokeObjectURL(url);url=null;$('preview').removeAttribute('src');$('previewBox').hidden=true;$('previewBox').classList.remove('full');$('file').value='';refresh();}
  function populate(){for(const k of ['name','number','email'])$(k).value=settings[k];$('auto').checked=settings.auto;}
  $('gear').onclick=()=>{populate();$('settings').hidden=!$('settings').hidden;};
  $('fill').onclick=()=>{fill(form,true);report('Agent information inserted. Click into each agent field and Tab out normally to verify Erie accepts it.');};
  $('save').onclick=()=>{if(!$('name').value.trim()||!$('number').value.trim()||!$('email').value.trim()||!$('email').checkValidity()){report('Enter valid agent information.',true);return;}settings={name:$('name').value.trim(),number:$('number').value.trim(),email:$('email').value.trim(),auto:$('auto').checked};GM_setValue(key,settings);$('settings').hidden=true;if(settings.auto)fill(form);report('Settings saved. Use Fill Agent Info to replace existing fields.');};
  $('reset').onclick=()=>{settings={...defaults};GM_setValue(key,settings);populate();report('Defaults restored. Use Fill Agent Info to apply them.');};
  async function process(file){if(!file||busy||disposed)return;if(!/\.(pdf|png|jpe?g|webp|bmp|gif)$/i.test(file.name)&&!/^(application\/pdf|image\/(png|jpeg|webp|bmp|gif))$/.test(file.type)){report('Use a PDF, image or screenshot. Outlook email files are not supported.',true);return;}clear();busy=true;refresh();report('Preparing '+file.name+'…');try{const result=await convert(file,report);if(disposed)return;if(result.blob.size>limit)throw Error('Converted image exceeds 9.5 MB.');prepared=result;url=URL.createObjectURL(result.blob);$('preview').src=url;$('previewBox').hidden=false;report(`Ready: ${result.pages} page(s) · ${(result.blob.size/1e6).toFixed(2)} MB · within 10 MB limit. Review the preview before attaching.`,false,true);}catch(e){if(!disposed)report('Conversion failed: '+(e.message||e),true);}finally{busy=false;refresh();}}
  $('browse').onclick=()=>$('file').click();$('file').onchange=()=>process($('file').files[0]);
  const drop=$('drop');drop.ondragover=e=>{e.preventDefault();drop.classList.add('over');};drop.ondragleave=()=>drop.classList.remove('over');drop.ondrop=e=>{e.preventDefault();e.stopPropagation();drop.classList.remove('over');if(e.dataTransfer.files.length!==1){report('Drop one consent document at a time.',true);return;}process(e.dataTransfer.files[0]);};
  drop.onpaste=e=>{const f=[...e.clipboardData.items].find(i=>i.kind==='file'&&i.type.startsWith('image/'))?.getAsFile();if(f){e.preventDefault();process(f);}};
  $('show').onclick=()=>{
   if(!prepared||previewDialog?.open)return;
   const dialog=document.createElement('dialog');previewDialog=dialog;
   dialog.style.cssText='width:94vw;max-width:94vw;height:90vh;max-height:90vh;padding:12px;border:1px solid #94aec3;border-radius:8px;color:#253447;background:white;';
   dialog.innerHTML=`<style>.viewer{height:100%;display:flex;flex-direction:column;gap:8px}.viewerbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.viewscroll{flex:1;min-height:0;overflow:auto;background:#e6ebef;cursor:grab;touch-action:none;overscroll-behavior:contain}.viewstage{display:flex;min-width:100%;min-height:100%;width:max-content;height:max-content;align-items:center;justify-content:center;padding:12px}.viewstage img{display:block;flex:none;max-width:none!important;max-height:none!important;object-fit:fill;margin:0;user-select:none;pointer-events:none}.viewinfo{font-size:12px;color:#4f6577}</style><div class="viewer"><div class="viewerbar"><strong style="flex:1">Consent Document Preview</strong><button data-z="out" aria-label="Zoom out">−</button><span data-z="percent">—</span><button data-z="in" aria-label="Zoom in">+</button><button data-z="actual">Actual Size</button><button data-z="fit">Fit Window</button><button data-z="close">Close ✕</button></div><div class="viewscroll" tabindex="0" aria-label="Document preview; scroll wheel to zoom, drag to pan"><div class="viewstage"><img alt="Consent document" draggable="false"></div></div><div class="viewinfo"></div></div>`;
   const sc=dialog.querySelector('.viewscroll'),img=dialog.querySelector('img'), info=dialog.querySelector('.viewinfo');
   const control=k=>dialog.querySelector(`[data-z="${k}"]`);let scale=1,fitMode=true,drag=null;
   function zoom(next,x=sc.clientWidth/2,y=sc.clientHeight/2){
    if(!img.naturalWidth)return;
    const r=sc.getBoundingClientRect(),before=img.getBoundingClientRect();
    const px=(r.left+x-before.left)/scale,py=(r.top+y-before.top)/scale;
    scale=Math.max(.001,Math.min(8,next));img.style.width=(img.naturalWidth*scale)+'px';img.style.height=(img.naturalHeight*scale)+'px';
    const after=img.getBoundingClientRect();sc.scrollLeft+=after.left+px*scale-r.left-x;sc.scrollTop+=after.top+py*scale-r.top-y;
    control('percent').textContent=(scale<.1?(scale*100).toFixed(1):Math.round(scale*100))+'%';
   }
   function fit(){fitMode=true;zoom(Math.min(1,Math.max(1,sc.clientWidth-26)/img.naturalWidth,Math.max(1,sc.clientHeight-26)/img.naturalHeight));sc.scrollTop=0;sc.scrollLeft=0;}
   control('out').onclick=()=>{fitMode=false;zoom(scale/1.25);};control('in').onclick=()=>{fitMode=false;zoom(scale*1.25);};control('actual').onclick=()=>{fitMode=false;zoom(1);};control('fit').onclick=fit;control('close').onclick=()=>dialog.close();
   sc.addEventListener('wheel',e=>{e.preventDefault();fitMode=false;const r=sc.getBoundingClientRect();zoom(scale*(e.deltaY<0?1.15:1/1.15),e.clientX-r.left,e.clientY-r.top);},{passive:false});
   sc.onpointerdown=e=>{if(e.button!==0)return;drag={x:e.clientX,y:e.clientY,l:sc.scrollLeft,t:sc.scrollTop};sc.setPointerCapture(e.pointerId);sc.style.cursor='grabbing';};
   sc.onpointermove=e=>{if(drag){sc.scrollLeft=drag.l+drag.x-e.clientX;sc.scrollTop=drag.t+drag.y-e.clientY;}};
   sc.onpointerup=sc.onpointercancel=sc.onlostpointercapture=()=>{drag=null;sc.style.cursor='grab';};
   const ro=new ResizeObserver(()=>{if(fitMode&&img.naturalWidth)fit();});ro.observe(sc);
   dialog.addEventListener('close',()=>{ro.disconnect();dialog.remove();previewDialog=null;},{once:true});
   img.onload=()=>{info.textContent=`${img.naturalWidth} × ${img.naturalHeight} pixels · ${prepared.ext.toUpperCase()} · ${(prepared.blob.size/1e6).toFixed(2)} MB`;fit();};
   img.onerror=()=>{info.textContent='Image preview could not be loaded.';};root.append(dialog);dialog.showModal();img.src=url;
  };
  function filename(){const policy=(form.querySelector('.mx-name-textBox5 input')?.value||'').trim().replace(/[^a-zA-Z0-9_-]/g,'_');return (policy?policy+'_':'')+'Tier_Rescore_Consent.'+prepared.ext;}
  function download(){if(!prepared)return;const a=document.createElement('a');a.href=url;a.download=filename();a.click();report('Image save requested. Use Erie’s Choose File button to select the saved image.');}
  $('saveImage').onclick=download;
  const modalSelector='.mx-window[role="dialog"] .mx-name-RetierRequestImageUploader';
  const nativeName=()=>{const cell=form.querySelector('.file-chosen-cell');const text=cell?.textContent.trim()||'';return /^(?:no file (?:chosen|selected|attached)|\.\.\.|none)$/i.test(text)?'':text;};
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  function enabled(el){return el&&!el.disabled&&el.dataset.disabled!=='true'&&el.getAttribute('aria-disabled')!=='true';}
  const conceal=document.createElement('style');conceal.textContent='.mci-rescore-auto-modal{opacity:0!important;pointer-events:none!important}';document.head.append(conceal);
  $('attach').onclick=async()=>{
   if(!prepared||busy||disposed)return;
   if(prepared.blob.size>limit){report('Image exceeds the 9.5 MB safety limit.',true);return;}
   if(document.querySelector(modalSelector)){report('Close Erie’s manually opened attachment window first, or use it normally.',true);return;}
   busy=true;operation="attach";attachedName=null;refresh();let popup=null,saveClicked=false;
   const file=new File([prepared.blob],filename(),{type:prepared.blob.type});
   const existing=nativeName();
   const getUploader=()=>document.querySelector(modalSelector);
   const otherDialog=()=>[...document.querySelectorAll('.mx-window[role="dialog"]')].some(d=>d!==popup&&d.getClientRects().length&&getComputedStyle(d).visibility!=='hidden');
   const check=()=>{if(disposed)throw Error('Form closed.');if(otherDialog())throw Error('Erie opened another dialog. Review its message.');};
   try{
    const choose=form.querySelector('button.mx-name-btn_SubmitRequest3');if(!enabled(choose))throw Error('Erie Choose File button is unavailable.');
    report('Attaching document…');choose.click();
    let uploader;const until=Date.now()+12000;
    while(!(uploader=getUploader())&&Date.now()<until&&!disposed)await pause(75);
    if(!uploader)throw Error('Erie attachment dialog did not open.');
    popup=uploader.closest('.mx-window');popup.classList.add('mci-rescore-auto-modal');check();
    const input=uploader.querySelector('.mx-name-imageUploader2 input[type="file"]');if(!enabled(input))throw Error('Erie file input is unavailable.');
    const dt=new DataTransfer();dt.items.add(file);input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));
    // Wait for the carrier's own filename display, not merely our FileList assignment.
    const readyUntil=Date.now()+30000;let save=null;
    while(Date.now()<readyUntil){check();if(!popup.isConnected)throw Error('Attachment window closed before Save.');
     const current=getUploader();const shown=current?.querySelector('.mx-name-imageUploader2 input[readonly]')?.value||'';
     save=current?.querySelector('button[data-button-id$="RetierRequest_Image_Upload.actionButton1"]');
     if(shown.toLowerCase().includes(file.name.toLowerCase())&&enabled(save))break;
     save=null;await pause(150);
    }
    if(!save)throw Error('Erie did not confirm the selected filename or enable Save.');
    check();saveClicked=true;save.click();
    const confirmUntil=Date.now()+45000;
    while(Date.now()<confirmUntil){check();const closed=!popup.isConnected||!popup.getClientRects().length;
     if(closed&&nativeName().toLowerCase()===file.name.toLowerCase()){
      if(existing.toLowerCase()===file.name.toLowerCase()){report('Erie closed the attachment window and shows the same filename. Verify the replacement before submitting.',false);}
      else{attachedName=file.name;report('✓ Document successfully attached: '+file.name,false,true);}return;
     }await pause(200);
    }
    throw Error('Erie did not confirm the saved attachment in time.');
   }catch(e){if(!disposed)report('Attachment not confirmed: '+(e.message||e)+(saveClicked?' Check Erie’s form before retrying.':' Review the attachment popup, or use Save Image and Choose File.'),true);console.warn('[MCI Re-Score] Attachment not confirmed',e);}
   finally{popup?.classList.remove('mci-rescore-auto-modal');busy=false;operation="";if(!disposed){lastNative=nativeName();refresh();}}
  };
  async function removeAttachment(){
   if(busy||disposed||!nativeName())return false;
   if(document.querySelector(modalSelector)){report('Close Erie’s manually opened attachment window first.',true);return false;}
   busy=true;operation='remove';refresh();let popup=null;
   const check=()=>{if(disposed)throw Error('Form closed.');if([...document.querySelectorAll('.mx-window[role="dialog"]')].some(d=>d!==popup&&d.getClientRects().length&&getComputedStyle(d).visibility!=='hidden'))throw Error('Erie opened another dialog. Review its message.');};
   try{
    const choose=form.querySelector('button.mx-name-btn_SubmitRequest3');if(!enabled(choose))throw Error('Erie Choose File button is unavailable.');
    report('Removing attachment…');choose.click();
    let uploader;const until=Date.now()+12000;
    while(!(uploader=document.querySelector(modalSelector))&&Date.now()<until&&!disposed)await pause(75);
    if(!uploader||disposed)throw Error('Erie attachment dialog did not open.');
    popup=uploader.closest('.mx-window');popup.classList.add('mci-rescore-auto-modal');check();
    const cancel=uploader.querySelector('button[data-button-id$="RetierRequest_Image_Upload.actionButton2"]');
    if(!enabled(cancel))throw Error('Erie Cancel button is unavailable.');
    cancel.click();
    const end=Date.now()+30000;
    while(Date.now()<end){check();const closed=!popup.isConnected||!popup.getClientRects().length;
     if(closed&&form.querySelector('.file-chosen-cell')&&!nativeName()){
      attachedName=null;report('✓ Attachment removed from Erie. Your preview is retained if available.',false,true);return true;
     }await pause(200);
    }throw Error('Erie did not confirm removal in time.');
   }catch(e){if(!disposed)report('Removal not confirmed: '+(e.message||e)+' Check Erie’s form before submitting.',true);return false;}
   finally{popup?.classList.remove('mci-rescore-auto-modal');busy=false;operation='';if(!disposed){lastNative=nativeName();refresh();}}
  }
  $('remove').onclick=()=>removeAttachment();
  $('clear').onclick=async()=>{
   if(busy||disposed)return;
   if(nativeName()){
    if(window.confirm('Remove the attachment from Erie as well as clearing this preview?\n\nOK: remove attachment and clear preview.\nCancel: keep both unchanged.')){
     if(!await removeAttachment())return;
    }else return;
   }
   if(disposed)return;clear();report('Consent preview cleared.');
  };
  let manualWasOpen=false;
  const watchAttachment=setInterval(()=>{
   if(busy||disposed)return;
   const open=!!document.querySelector(modalSelector), current=nativeName();
   if(open&&!manualWasOpen)attachedName=null;
   if(!open&&(manualWasOpen||current!==lastNative)){
    if(current!==lastNative||manualWasOpen)attachedName=null;
    report(current?'Erie attachment: '+current+' — verify before submitting.':'No attachment on Erie’s form.',false,!!current);
   }
   manualWasOpen=open;lastNative=current;refresh();
  },500);
  lastNative=nativeName();refresh();
  const first=form.querySelector('.mx-name-inputContainer1');
  const last=form.querySelector('.mx-name-container13');
  if(!first||!last||first.parentElement!==last.parentElement)throw Error('Erie form layout not recognized.');
  const parent=first.parentElement;
  // Keep Mendix nodes in their original parent and order. Grid only changes visual placement.
  const native=[];for(let el=first;el;el=el.nextElementSibling){native.push(el);if(el===last)break;}
  const style=document.createElement('style');style.textContent=`
  .mci-rescore-layout{display:grid!important;grid-template-columns:minmax(0,1fr) minmax(0,1fr);column-gap:24px;align-items:start;grid-auto-rows:min-content;}
  .mci-rescore-layout > *{grid-column:1 / -1;min-width:0;}
  .mci-rescore-layout > .mci-rescore-field{grid-column:1;}
  .mci-rescore-layout > .mci-rescore-panel{grid-column:2;align-self:start;}
  .mci-rescore-layout > .mci-rescore-field input,.mci-rescore-layout > .mci-rescore-field select{max-width:100%;}
  @media(max-width:1050px){.mci-rescore-layout{display:block!important;}.mci-rescore-layout > .mci-rescore-panel{margin:10px 0 20px!important;}}
  `;
  // Explicit rows for preceding visible content and the six native field containers.
  const prior=[...parent.children].slice(0,[...parent.children].indexOf(first));
  const originals=new Map();
  function row(el,n){originals.set(el,el.style.gridRow);el.style.gridRow=String(n);}
  prior.forEach((el,i)=>row(el,i+1));
  const start=prior.length+2;
  native.forEach((el,i)=>{el.classList.add('mci-rescore-field');row(el,start+i);});
  toolbar.style.gridRow=String(start-1);first.before(toolbar);
  host.classList.add('mci-rescore-panel');host.style.margin='0';host.style.gridRow=`${start} / span ${native.length}`;last.after(host);
  let next=start+native.length;for(let el=host.nextElementSibling;el;el=el.nextElementSibling)row(el,next++);
  document.head.append(style);parent.classList.add('mci-rescore-layout');
  if(settings.auto)fill(form); console.info('[MCI Re-Score] Assistant mounted');
  return {form,host,dispose(){disposed=true;clearInterval(watchAttachment);clear();conceal.remove();host.remove();toolbar.remove();style.remove();parent.classList.remove('mci-rescore-layout');for(const [el,old] of originals){el.style.gridRow=old;el.classList.remove('mci-rescore-field');}}};
 }
 function scan(){
  const heading=[...document.querySelectorAll('h5,h4,h3,h2,h1,.mx-name-txt_heading')].find(el=>el.textContent.trim()==='Tier Re-Score Request Form');
  const form=heading?.closest('.photo-upload-form') || heading?.closest('.container-forms');
  const ready=form&&Object.values(fields).every(sel=>form.querySelector(sel))&&form.querySelector('.mx-name-inputContainer1')&&form.querySelector('.mx-name-container13');
  if(active&&(!ready||active.form!==form||!active.host.isConnected)){active.dispose();active=null;}
  if(ready&&!active){try{active=mount(form);}catch(e){console.error('[MCI Re-Score] Mount failed',e);}}
 }
 let timer;new MutationObserver(()=>{if(!timer)timer=setTimeout(()=>{timer=null;scan();},150);}).observe(document.documentElement,{childList:true,subtree:true});
 setInterval(scan,1200);scan();
})();
