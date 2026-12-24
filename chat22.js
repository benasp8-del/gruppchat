export function chatFeatures({ $, db, rpc, node, button, state, drawRooms, merge, bottom, nearBottom, loadOlder, report }) {
  let counts = new Map(), request = 0, refreshTimer, readTimer, typingTimer, lastTyping = 0;
  let readPending = null, readBusy = false;
  const input = $('input');
  const marker = node('div', 'gc22-unread-marker', 'Olästa meddelanden');
  const typing = new Map();
  const suggestions = $('mention-options');
  let chosen = [];
  let pollRequest = 0;
  let pollTimer;

  function queueCounts() {
    clearTimeout(refreshTimer);
    const { uid } = state();
    if (uid && db.chatFeatures && !document.hidden) refreshTimer = setTimeout(async () => {
      const current = ++request;
      try {
        const rows = await rpc('unread');
        if (state().uid !== uid || current !== request) return;
        counts = new Map(rows.map(row => [row.room_id,row]));
        drawRooms();
      } catch (error) { console.warn('Olästa kunde inte uppdateras', error.code); }
    }, 350);
  }
  function divider(v) {
    marker.remove();
    const first = v?.nodes.get(v.firstUnread);
    if (first?.isConnected) first.before(marker);
  }
  async function opened(v) {
    if (!db.chatFeatures || v.channel !== 'chat') return false;
    const known = counts.get(v.room);
    let status = known;
    if (!status) {
      try { status = (await rpc('unread')).find(row => row.room_id === v.room); }
      catch { queueCounts(); }
    }
    if (state().view !== v) return true;
    v.firstUnread = status?.first;
    divider(v);
    if (v.firstUnread) {
      const first = v.nodes.get(v.firstUnread);
      $('new-messages-btn').textContent = '↓ Hoppa till nya meddelanden';
      $('new-messages-btn').hidden = false;
      if (first) marker.scrollIntoView({ block: 'start' });
      else $('messages').scrollTop = 0;
      return true;
    }
    return false;
  }
  function reading(force = false) {
    if (!db.chatFeatures) return;
    const { view: v } = state();
    if (v?.channel !== 'chat' || v.loadingInitial || v.openingUnread || document.hidden || !nearBottom() || (!force && v.firstUnread && !v.nodes.has(v.firstUnread))) return;
    const id = v.lastReadCandidate?.id;
    if (!id || id === v.readId) return;
    readPending = { v,id };
    if (!readBusy) {
      clearTimeout(readTimer);
      readTimer = setTimeout(flushRead, 200);
    }
  }
  async function flushRead() {
    const next = readPending;
    readPending = null;
    if (!next || next.v !== state().view || document.hidden) return;
    readBusy = true;
    try {
      await rpc('mark_read',{ p_room:next.v.room,p_message:next.id });
      next.v.readId=next.id;
      queueCounts();
    } catch (error) { console.warn('Lässtatus kunde inte sparas', error.code); }
    finally {
      readBusy = false;
      if (readPending) readTimer = setTimeout(flushRead, 200);
    }
  }
  async function jump(v) {
    if (!db.chatFeatures || !v?.firstUnread || v.nodes.has(v.firstUnread)) { bottom(); reading(true); return; }
    while (state().view === v && v.hasOlder && !v.nodes.has(v.firstUnread)) {
      if (v.loadingOlder || v.syncing) return;
      await loadOlder();
      if (v.olderFailed) return;
    }
    if (state().view !== v) return;
    if (v.nodes.has(v.firstUnread)) { divider(v); marker.scrollIntoView({ block: 'start' }); }
    else { bottom(); reading(true); }
  }
  function renderTyping() {
    clearTimeout(typingTimer);
    const { uid, members, view } = state();
    const names = [];
    let next = Infinity;
    for (const [id, expires] of typing) {
      if (expires <= Date.now()) { typing.delete(id); continue; }
      next = Math.min(next, expires);
      const member = members.find(m => m.user_id === id && m.moderation?.action !== 'kick');
      if (member && id !== uid) names.push(member.display_name);
    }
    const indicator = $('typing-status');
    indicator.textContent = names.length > 1 ? names.length + ' personer skriver…' : names.length ? names[0] + ' skriver…' : '';
    indicator.hidden = view?.channel !== 'chat' || !names.length || document.hidden;
    if (next < Infinity) typingTimer = setTimeout(renderTyping, Math.max(10, next - Date.now()));
  }
  function receiveTyping(row) {
    if (state().view?.room !== row.room_id) return;
    typing.set(row.user_id, Math.min(Date.parse(row.expires_at), Date.now()+5000));
    renderTyping();
  }
  function clearDraft() {
    chosen = [];
    suggestions.hidden = true;
    suggestions.replaceChildren();
  }
  function reset() {
    clearDraft();
    typing.clear();
    lastTyping = 0;
    renderTyping();
    marker.remove();
    $('poll-editor').hidden = true;
  }
  function edit() {
    if (!db.chatFeatures || state().view?.channel !== 'chat') return;
    if (input.value.trim() && Date.now() - lastTyping > 2500 && !document.hidden) {
      lastTyping = Date.now();
      void rpc('typing',{ p_room:state().view.room }).catch(() => {});
    }
    suggestions.replaceChildren();
    const before = input.value.slice(0,input.selectionStart);
    const match = /(?:^|\s)@([^@\s]{0,20})$/u.exec(before);
    const candidates = match ? state().members.filter(m => m.user_id !== state().uid && m.moderation?.action !== 'kick' &&
      m.display_name.toLocaleLowerCase('sv-SE').includes(match[1].toLocaleLowerCase('sv-SE'))).slice(0,8) : [];
    for (const person of candidates) {
      const label = '@' + person.display_name;
      const duplicate = state().members.some(m => m.user_id !== person.user_id && m.display_name === person.display_name);
      const option = button(label + (duplicate ? ' · ' + person.user_id.slice(0,8) : ''), () => {
        if (input.value.slice(0,before.length) !== before) return;
        const start = before.lastIndexOf('@');
        input.setRangeText(label + ' ',start,before.length,'end');
        chosen.push({ label, id:person.user_id, start });
        suggestions.hidden = true;
        input.focus();
      });
      suggestions.append(option);
    }
    suggestions.hidden = !candidates.length;
  }
  input.addEventListener('keydown', event => {
    if (suggestions.hidden) return;
    if (event.key === 'Escape') suggestions.hidden = true;
    if (event.key === 'ArrowDown') { event.preventDefault(); suggestions.querySelector('button')?.focus(); }
  });
  input.addEventListener('beforeinput', event => {
    const start = input.selectionStart, end = input.selectionEnd, size = input.value.length;
    const from = start === end && event.inputType.includes('Backward') ? Math.max(0,start-1) : start;
    const to = start === end && event.inputType.includes('Forward') ? end+1 : end;
    const preserved = chosen.filter(p => to <= p.start || from >= p.start+p.label.length);
    queueMicrotask(() => {
      chosen = preserved.map(p => from <= p.start ? {...p,start:p.start+input.value.length-size} : p)
        .filter(p => p.start>=0 && input.value.slice(p.start,p.start+p.label.length) === p.label);
    });
  });
  input.addEventListener('input',edit);
  function messageText() {
    let value = input.value;
    for (const p of [...chosen].sort((a,b) => b.start-a.start)) {
      if (value.slice(p.start,p.start+p.label.length) === p.label) value = value.slice(0,p.start)+'@{'+p.id+'}'+value.slice(p.start+p.label.length);
    }
    return value.trim();
  }

  function renderPoll(v,row,bubble) {
    const poll = row.poll;
    if (!poll) return;
    const host = node('div','gc22-poll');
    host.append(node('p','hint', (poll.anonymous ? 'Anonym' : 'Öppen') + ' omröstning · ' + (poll.closed ? 'Avslutad' : poll.multiple ? 'Flera val' : 'Ett val')));
    const results = document.createElement('div');
    results.dataset.pollResults = row.id;
    host.append(results);
    bubble.append(host);
    queuePolls(v);
  }
  function queuePolls(v) {
    if (!db.chatFeatures) return;
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      const current = ++pollRequest;
      const cards = [...$('messages').querySelectorAll('[data-poll-results]:not([data-poll-revision])')];
      try {
        for (let i=0;i<cards.length;i+=50) {
          if (state().view !== v || pollRequest !== current) return;
          const batch=cards.slice(i,i+50);
          const data=await rpc('poll_results',{ p_room:v.room,p_ids:batch.map(el => el.dataset.pollResults) });
          if (state().view !== v || pollRequest !== current) return;
          for (const target of batch) {
            if (!target.isConnected) continue;
            const row=v.rows.get(target.dataset.pollResults);
            const result=data[row.id];
            if (result) paintResults(v,row,target,result);
          }
        }
      } catch (error) { report(error); }
    },80);
  }
  function paintResults(v,row,target,result) {
    target.dataset.pollRevision=String(row.revision);
    const poll=row.poll;
    const inputs=[];
    const form=document.createElement('form');
    form.append(node('p','hint',result.total+' röstande'));
    poll.options.forEach((option,i) => {
      const info=result.options[i];
      const label=document.createElement('label');
      if (!poll.closed && !result.mine) {
        const choice=document.createElement('input');
        choice.type=poll.multiple ? 'checkbox' : 'radio';
        choice.name='vote';
        inputs.push(choice);
        label.append(choice);
      }
      const percent=result.total ? Math.round(info.count/result.total*100) : 0;
      label.append((result.mine?.includes(i+1) ? '✓ ' : '') + option + ' · '+ info.count+' ('+percent+' %)');
      form.append(label);
      if (info.voters?.length) form.append(node('div','hint',info.voters.join(', ')));
    });
    async function act(close) {
      const data=await rpc('poll_action',{p_room:v.room,p_message:row.id,
        p_choices:inputs.flatMap((choice,i)=>choice.checked?[i+1]:[]),p_close:close});
      if (state().view===v && target.isConnected) paintResults(v,
        close ? {...row,poll:{...poll,closed:true}} : row,target,data[row.id]);
    }
    if (inputs.length) form.append(button('Rösta',()=>act(false)));
    if (!poll.closed && row.author_id===state().uid) form.append(button('Avsluta',()=> {
      if (confirm('Avsluta omröstningen?')) return act(true);
    }));
    target.replaceChildren(form);
  }
  const editor=$('poll-editor');
  let draft;
  editor.addEventListener('submit',async event => {
    event.preventDefault();
    const { view:v }=state();
    if (v?.channel!=='chat') return;
    const data=new FormData(editor);
    const question=data.get('question');
    const options=data.get('options').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    const values={p_room:v.room,p_question:question,p_options:options,p_multiple:data.has('multiple'),p_anonymous:data.has('anonymous')};
    const key=JSON.stringify(values);
    if (draft?.key!==key) draft={key,id:crypto.randomUUID()};
    const submit=editor.querySelector('[type=submit]');
    submit.disabled=true;
    try {
      const row=await rpc('poll_create',{...values,p_id:draft.id});
      if (state().view===v) { merge(v,[row],{live:true}); editor.reset(); editor.hidden=true; }
      draft=null;
    } catch(error) { report(error); }
    finally { submit.disabled=false; }
  });
  $('poll-open').onclick=() => {
    if (state().view?.channel!=='chat') return;
    editor.hidden=!editor.hidden;
    if (!editor.hidden) editor.elements.question.focus();
  };
  return { counts: id=>counts.get(id), queueCounts, opened, divider, reading, jump, reset, receiveTyping,
    renderTyping, messageText, clearDraft, renderPoll, clearIdentity:()=>{ ++request; counts.clear(); readPending=null; } };
}
