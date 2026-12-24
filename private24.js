import { compareMessages, PAGE_SIZE } from './backend.js?v=2.4.2';

export function privateChat({ $, db, rpc, node, button, identity, hasRoom, report }) {
  const panel=$('private-panel'), roster=$('private-people'), log=$('private-log'), form=$('private-form');
  const screen=$('chat-screen');
  const conversations=$('private-threads');
  const entries=new Map();
  let directory, active, rows=new Map(), closeWatch, timer, lastTyping=0, fetching=false, initial=false;
  let older=false, reading, epoch=0, revision=0, draft;
  const urls=new Set();
  const labels={accepted:'Vän',pending:'Förfrågan',closed:'Tidigare konversation'};
  const categories={harassment:'Trakasserier',spam:'Spam',privacy:'Integritet',other:'Övrigt'};
  const current=()=>directory?.people.find(person=>person.thread===active);
  const close=()=>{
    const wasOpen=!panel.hidden;
    epoch++; revision++; panel.hidden=true; clearTimeout(timer);
    $('private-directory').hidden=true;
    $('private-conversations').hidden=true;
    screen.classList.remove('gc241-dm');
    $('groups-toggle').setAttribute('aria-pressed','true');
    $('private-toggle').setAttribute('aria-pressed','false');
    $('friends-toggle').setAttribute('aria-pressed','false');
    if(wasOpen&&!hasRoom()) {
      screen.classList.remove('active');
      $('join-screen').classList.add('active');
    }
    closeWatch?.(); closeWatch=null; active=null; directory=null; rows.clear(); draft=null;
    for(const url of urls) URL.revokeObjectURL(url);
    urls.clear();
    for (const image of log.querySelectorAll('img')) imageObserver.unobserve(image);
    entries.clear(); log.replaceChildren(); roster.replaceChildren(); conversations.replaceChildren(); $('friend-result').replaceChildren(); form.reset();
    $('private-error').textContent='';
    $('friend-id').textContent=''; $('friends-toggle').textContent='Vänner';
    $('private-heading').textContent='Välj en privat konversation';
  };
  async function act(id,action) {
    await rpc('friend_action',{p_person:id,p_action:action});
    $('friend-result').replaceChildren();
    await refresh();
  }
  function showDirectory() {
    $('friend-id').textContent=directory.mine;
    const pending=directory.people.filter(p=>p.status==='pending'&&!p.outgoing).length;
    $('friends-toggle').textContent='Vänner'+(pending?' · '+pending:'');
    const savedFocus=document.activeElement;
    const focused=roster.contains(savedFocus);
    const focusIndex=focused?[...roster.querySelectorAll('button')].indexOf(savedFocus):-1;
    roster.replaceChildren();
    conversations.replaceChildren();
    const sections=Object.fromEntries(['Inkommande förfrågningar','Skickade förfrågningar','Vänner','Blockerade'].map(title=>{
      const section=node('section','');
      section.append(node('h3','',title));
      roster.append(section);
      return [title,section];
    }));
    for(const person of directory.people) {
      if(person.has_messages || person.thread===active) {
        const title=person.name+(person.unread?' · '+person.unread+' olästa':'');
        const thread=button(title,()=>selectThread(person.thread));
        if(person.thread===active) thread.setAttribute('aria-current','true');
        conversations.append(thread);
      }
      if(person.status==='closed') continue;
      const row=node('div','gc24-person');
      const name=person.name+' · '+labels[person.status]+(person.online?' · Online':'')+(person.unread?' · '+person.unread+' olästa':'');
      row.append(node('span','',name));
      if(person.status==='pending') {
        if(person.outgoing) row.append(button('Avbryt',()=>act(person.id,'cancel')));
        else row.append(button('Acceptera',()=>act(person.id,'accept')),button('Neka',()=>act(person.id,'decline')));
      }
      if(person.status==='accepted') row.append(button('Starta konversation',()=>selectThread(person.thread)),
        button('Ta bort vän',()=>act(person.id,'remove')));
      if(!directory.blocked.some(p=>p.id===person.id)) row.append(button('Blockera',()=>{
        if(confirm('Blockera '+person.name+'?')) return act(person.id,'block');
      }));
      sections[person.status==='accepted'?'Vänner':person.outgoing?'Skickade förfrågningar':'Inkommande förfrågningar'].append(row);
    }
    for(const person of directory.blocked) {
      const row=node('div','gc24-person',person.name+' · Blockerad');
      row.append(button('Avblockera',()=>act(person.id,'unblock')));
      sections.Blockerade.append(row);
    }
    for(const section of Object.values(sections)) if(section.childElementCount===1) section.append(node('p','hint','Inga'));
    if(!conversations.childElementCount) conversations.append(node('p','hint','Starta en konversation under Vänner.'));
    if(focusIndex>=0) roster.querySelectorAll('button')[focusIndex]?.focus({preventScroll:true});
    form.hidden=current()?.status!=='accepted' || !$('private-conversations').hidden && panel.hidden || !$('private-directory').hidden;
    $('private-typing').textContent=current()?.typing ? current().name+' skriver…' : '';
  }
  async function refresh() {
    const who=identity(), serial=++revision;
    if(!who || !db.chatFeatures) return;
    const value=await rpc('friends',{p_find:null});
    if(who!==identity() || serial!==revision) return;
    if(JSON.stringify(directory)===JSON.stringify(value)) return;
    directory=value;
    showDirectory();
  }
  async function tick() {
    clearTimeout(timer);
    if(panel.hidden) return;
    try { if(!document.hidden && navigator.onLine) await refresh(); }
    catch(error) { report(error); }
    finally { if(!panel.hidden) timer=setTimeout(tick,active?3000:10000); }
  }
  async function open(mode='dm') {
    if(!identity() || !db.chatFeatures) throw Error('Välj först ett namn i Gruppchat.');
    panel.hidden=false;
    $('private-directory').hidden=mode!=='friends';
    $('private-conversations').hidden=mode!=='dm';
    panel.classList.toggle('gc242-friends',mode==='friends');
    $('private-heading').textContent=mode==='friends'?'Vänner':current()?.name||'Välj en privat konversation';
    screen.classList.add('active','gc241-dm');
    $('join-screen').classList.remove('active');
    $('groups-toggle').setAttribute('aria-pressed','false');
    $('private-toggle').setAttribute('aria-pressed',String(mode==='dm'));
    $('friends-toggle').setAttribute('aria-pressed',String(mode==='friends'));
    if(directory) showDirectory();
    await tick();
  }
  async function selectThread(thread) {
    await open('dm');
    return openThread(thread);
  }
  function personResult(person) {
    const result=$('friend-result');
    result.replaceChildren();
    if(!person) { result.textContent='Ingen användare hittades.'; return; }
    result.append(node('span','',person.name),button('Skicka vänförfrågan',async()=>{
      await act(person.id,'request');
      result.textContent='Förfrågan har skickats eller finns redan.';
    }));
  }
  async function fromGroup(id,name) {
    if(id===identity()) return;
    await open('friends');
    personResult({id,name});
  }
  $('friend-search').addEventListener('submit',async event=>{
    event.preventDefault();
    try { personResult(await rpc('friends',{p_find:$('friend-query').value})); }
    catch(error) { report(error); }
  });
  async function markRead(row) {
    if(!row || document.hidden || row.id===reading || panel.hidden || log.scrollHeight-log.scrollTop-log.clientHeight>50) return;
    reading=row.id;
    try { await rpc('dm_state',{p_thread:row.thread,p_read:row.id,p_typing:false}); }
    catch(error) { if(reading===row.id) reading=null; report(error); }
  }
  function appendRows(batch,prepend=false) {
    const oldHeight=log.scrollHeight, stick=oldHeight-log.scrollTop-log.clientHeight<60;
    const fragment=document.createDocumentFragment();
    for(const row of [...batch].sort(compareMessages)) {
      const existing=entries.get(row.id);
      if(existing) {
        if(row.removed_at && !rows.get(row.id)?.removed_at) {
          rows.set(row.id,row);
          const image=existing.querySelector('img');
          if(image) { imageObserver.unobserve(image); if(image.src) { URL.revokeObjectURL(image.src); urls.delete(image.src); } }
          existing.replaceChildren(node('p','hint','Meddelandet har tagits bort.'));
        }
        continue;
      }
      rows.set(row.id,row);
      const entry=node('article','gc24-message'+(row.author_id===identity()?' own':''));
      entry.append(node('small','hint',(row.author_id===identity()?'Du':current()?.name||'Vän')+' · '+new Date(row.created_at).toLocaleString('sv-SE')));
      if(row.removed_at) entry.append(node('p','hint','Meddelandet har tagits bort.'));
      if(row.text) entry.append(node('p','',row.text));
      if(row.image_path) {
        const image=node('img','gc24-image');
        image.alt='Privat bild';
        image.loading='lazy';
        imageObserver.observe(image);
        image.dataset.path=row.image_path;
        entry.append(image);
      }
      if(row.author_id!==identity()&&!row.removed_at) {
        const form=node('form','gc24-report'); form.hidden=true;
        const category=document.createElement('select');
        category.setAttribute('aria-label','Kategori');
        for(const [key,value] of Object.entries(categories)) { const option=node('option','',value); option.value=key; category.append(option); }
        form.append(category,button('Skicka rapport',async()=>{
          await rpc('dm_report',{p_message:row.id,p_category:category.value});
          form.replaceChildren(node('span','hint','Rapporten är skickad.'));
        }));
        entry.append(button('Rapportera',()=>{form.hidden=!form.hidden;},'msg-action'),form);
      }
      fragment.append(entry);
      entries.set(row.id,entry);
    }
    if(prepend) { log.prepend(fragment); log.scrollTop+=log.scrollHeight-oldHeight; }
    else { log.append(fragment); if(stick) log.scrollTop=log.scrollHeight; }
    if(!prepend) void markRead([...rows.values()].sort(compareMessages).at(-1));
  }
  const imageObserver=new IntersectionObserver(entries=>{
    for(const entry of entries) if(entry.isIntersecting) {
      const img=entry.target;
      imageObserver.unobserve(img);
      db.dmImage(img.dataset.path).then(url=>{
        if(!img.isConnected) { URL.revokeObjectURL(url); return; }
        urls.add(url); img.src=url;
      }).catch(()=>{img.alt='Bilden kunde inte hämtas';});
    }
  },{root:log});
  async function history(thread, before=null) {
    return rpc('dm_page',{p_thread:thread,p_at:before?.created_at??null,p_id:before?.id??null});
  }
  async function openThread(thread) {
    if(thread===active) return;
    const version=++epoch;
    active=thread; draft=null; lastTyping=0; reading=null; fetching=false; initial=true;
    $('private-heading').textContent=current()?.name || 'Privat konversation';
    rows=new Map(); entries.clear(); closeWatch?.(); form.reset();
    $('private-older').hidden=true;
    for(const image of log.querySelectorAll('img')) imageObserver.unobserve(image);
    for(const url of urls) URL.revokeObjectURL(url);
    urls.clear(); log.replaceChildren();
    const buffered=[];
    closeWatch=db.watchDM(thread,row=>{
      if(version!==epoch) return;
      if(initial) buffered.push(row); else appendRows([row]);
    },async status=>{
      if(status!=='SUBSCRIBED' || version!==epoch || initial) return;
      try {
        const batch=await history(thread);
        if(version===epoch) appendRows(batch);
      } catch(error) { report(error); }
    });
    try {
      const batch=await history(thread);
      if(version!==epoch) return;
      older=batch.length===PAGE_SIZE;
      $('private-older').hidden=!older;
      appendRows([...batch,...buffered]);
      showDirectory();
    } finally { if(version===epoch) initial=false; }
  }
  $('private-older').onclick=async()=>{
    if(!older||fetching||!active) return;
    fetching=true;
    const version=epoch;
    try {
      const batch=await history(active,[...rows.values()].sort(compareMessages)[0]);
      if(version!==epoch) return;
      older=batch.length===PAGE_SIZE;
      $('private-older').hidden=!older;
      appendRows(batch,true);
    } catch(error) { report(error); }
    finally { if(version===epoch) fetching=false; }
  };
  log.addEventListener('scroll',()=>void markRead([...rows.values()].sort(compareMessages).at(-1)));
  const input=$('private-input');
  input.addEventListener('input',()=>{
    if(!active || !input.value.trim() || Date.now()-lastTyping<3000) return;
    lastTyping=Date.now();
    void rpc('dm_state',{p_thread:active,p_read:null,p_typing:true}).catch(()=>{});
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!active) return;
    const file=$('private-file').files[0], text=file?null:input.value.trim();
    if(!text&&!file) return;
    const ext={'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp','image/avif':'avif'};
    if(file&&(!ext[file.type]||file.size>8388608)){report(Error('Välj en stödd bild på högst 8 MB.'));return;}
    const thread=active, version=epoch;
    if(draft?.file!==file||draft?.text!==text||draft?.thread!==thread) draft={id:crypto.randomUUID(),file,text,thread};
    const payload=draft;
    const path=file?[thread,identity(),payload.id+'.'+ext[file.type]].join('/'):null;
    const submit=form.querySelector('[type=submit]');
    submit.disabled=true;
    try {
      if(path&&!payload.uploaded) {await db.dmUpload(path,file);payload.uploaded=true;}
      if(version!==epoch) return;
      const row=await rpc('dm_send',{p_thread:thread,p_id:payload.id,p_text:text,p_image:path});
      if(version===epoch) { appendRows([row]); if(input.value.trim()===text||file) form.reset(); draft=null; }
    } catch(error) { report(error); }
    finally { submit.disabled=false; }
  });
  $('private-emoji').onclick=()=>{input.setRangeText('🙂',input.selectionStart,input.selectionEnd,'end');input.focus();};
  $('groups-toggle').onclick=close;
  $('friends-toggle').onclick=()=>open('friends').catch(report);
  panel.addEventListener('keydown',event=>{ if(event.key==='Escape') close(); });
  for(const id of ['private-toggle','private-home']) $(id).onclick=()=>open().catch(report);
  return {close,fromGroup,refresh};
}
