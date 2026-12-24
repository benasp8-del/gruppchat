import { deployment, sandbox } from './config.js?v=2.3';
import { captchaToken } from './turnstile.js?v=2.3';
import { connect, compareMessages, cursor, PAGE_SIZE } from './backend.js?v=2.4.2';
import { activityChart } from './charts.js?v=2.3';
import { chatFeatures } from './chat22.js?v=2.3';
import { privateChat } from './private24.js?v=2.4.2';

const $ = id => document.getElementById(id);
const db = await connect(sandbox).catch(error => {
  $('error').textContent = error.message;
  $('error').hidden = false;
  throw error;
});
const box = $('messages');
const older = $('older');
const dm = privateChat({ $, db, rpc, node, button, identity:()=>profile && uid, hasRoom:()=>Boolean(room), report:error=>{ $('private-error').textContent=error.message||String(error); if($('private-panel').hidden) report(error); } });
const features = chatFeatures({ $, db, rpc, node, button, state: () => ({ uid, members, view }), drawRooms, merge, bottom, nearBottom, loadOlder, report });
$('poll-open').hidden = !db.chatFeatures;
const formatTime = new Intl.DateTimeFormat('sv-SE', { hour: '2-digit', minute: '2-digit' });
const roomWatches = new Map();
const unread = new Map();
const notified = new Set();
const imageUrls = new Set();
const roomStats = new Map();
let uid = null;
let profile = null;
let rooms = [];
let room = null;
let members = [];
let online = new Set();
let presence = null;
let stopTyping;
let view = null;
let opening = 0;
let authEpoch = 0;
let namesInFlight;
let roomAction = false;
let sending = false;
let pendingSend = null;
let reply = null;
let control = { locked: false, message: '' };
let stopControl;
let controlSubscribed = false;
let newCount = 0;
let pinnedVersion = 0;
let profileReady = false;
let sessionLoad = null;
let sessionTarget = null;
const dialogIds = ['settings-modal', 'group-info', 'members-modal', 'group-customize-modal'];
let access = { suspended: false, until_at: null };

function node(tag, className = '', value = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = value;
  return el;
}
function button(label, fn, className = 'btn secondary') {
  const b = node('button', className, label);
  b.type = 'button';
  b.onclick = () => Promise.resolve().then(fn).catch(report);
  return b;
}
function report(error, kind = 'action') {
  const target = room ? $('chat-status') : $('error');
  const code = error?.code || String(error?.status || '');
  const detail = error?.message || String(error);
  if (code === 'PT429' && detail.startsWith('Långsamt läge')) {
    target.textContent = detail;
  } else if (['PT429', '429', 'over_request_rate_limit'].includes(code) || /för många|too many|rate limit/i.test(detail)) {
    target.textContent = 'För många försök. Vänta en stund och försök sedan igen.';
  } else if (['captcha_failed', 'captcha_verification_failed'].includes(code)) {
    target.textContent = 'Registreringskontrollen misslyckades. Ladda om sidan och försök igen.';
  } else {
    target.textContent = detail;
  }
  target.dataset.kind = kind;
  target.hidden = false;
}
function clearStatus() {
  $('error').hidden = $('chat-status').hidden = true;
}
function clearConnectionStatus() {
  for (const id of ['error', 'chat-status']) {
    const target = $(id);
    if (target.dataset.kind === 'connection') target.hidden = true;
  }
}
function rpc(name, args) {
  return db.rpc('gc2_' + name, args);
}
function rejectOffline() {
  if (!navigator.onLine) throw new Error('Du är offline. Dina inmatningar finns kvar. Försök igen när anslutningen är tillbaka.');
}
function updateName() {
  $('username').value = profile?.display_name || '';
  $('username').readOnly = Boolean(profile);
  $('settings-name').textContent = profile?.display_name || 'Inget namn valt';
}
function readLocal(key) {
  try { return localStorage.getItem('gc2-' + key); } catch { return null; }
}
function writeLocal(key, value) {
  try { localStorage.setItem('gc2-' + key, value); } catch {}
}
function restoreUnread() {
  dm.close();
  unread.clear();
  features.clearIdentity();
  if (db.chatFeatures) return;
  try {
    for (const [id, count] of JSON.parse(readLocal('unread-' + uid) || '[]')) unread.set(id, count);
  } catch {}
}
function saveUnread() {
  if (uid) writeLocal('unread-' + uid, JSON.stringify([...unread]));
}
function applyControl(state) {
  control = state;
  showAnnouncement(state.announcement);
  $('lock-message').textContent = control.message || 'Gruppchat är tillfälligt pausad.';
  $('lock-screen').hidden = !control.locked;
  const blocked = timedOut();
  $('input').disabled = control.locked || access.suspended || view?.channel === 'schedule' || blocked;
  $('input').placeholder = blocked ? 'Du har fått timeout.' : 'Skriv ett meddelande…';
  for (const id of ['attach', 'attach2', 'feature-image']) $(id).disabled = control.locked || access.suspended || blocked;
  $('form').querySelector('.send').disabled = control.locked || access.suspended || blocked;
}
function timedOut() {
  const rule = members.find(m => m.user_id === uid)?.moderation;
  return rule?.action === 'timeout' && Date.parse(rule.until_at) > Date.now();
}
async function loadControl() {
  const epoch = authEpoch;
  const state = await rpc('control_state');
  if (epoch === authEpoch) applyControl(state);
}
async function refreshAccess() {
  if (!uid) return;
  const epoch = authEpoch;
  const state = await rpc('my_access');
  if (epoch !== authEpoch) return;
  if (typeof state?.suspended !== 'boolean') throw new Error('Kunde inte läsa åtkomststatus från servern.');
  const changed = access.suspended !== state.suspended;
  access = state;
  $('gc2-suspended').hidden = !state.suspended;
  $('gc2-suspended-text').textContent = state.until_at
    ? 'Avstängd till ' + new Date(state.until_at).toLocaleString('sv-SE') + '.'
    : 'Kontot är avstängt tills vidare.';
  if (state.suspended) {
    if (room) resetRoom();
    if (rooms.length || roomWatches.size) {
      for (const stop of roomWatches.values()) stop();
      roomWatches.clear();
      rooms = [];
      drawRooms();
    }
  } else if (changed) {
    if (!profile) {
      const currentProfile = await rpc('me');
      if (epoch !== authEpoch) return;
      profile = currentProfile;
      updateName();
    }
    if (profile) await loadRooms();
  }
  applyControl(control);
}
function useSession(session) {
  const id = session?.user?.id ?? null;
  if (sessionLoad && sessionTarget === id) return sessionLoad;
  sessionTarget = id;
  const task = initializeSession(session).finally(() => { if (sessionLoad === task) sessionLoad = null; });
  sessionLoad = task;
  return task;
}

async function initializeSession(session) {
  roomStats.clear();
  const id = session?.user?.id ?? null;
  if (id === uid && (id === null || profileReady)) return;
  const epoch = ++authEpoch;
  resetRoom();
  for (const stop of roomWatches.values()) stop();
  roomWatches.clear();
  stopControl?.();
  stopControl = null;
  controlSubscribed = false;
  applyControl({ locked: false, message: '', announcement: '' });
  uid = id;
  access = { suspended: false, until_at: null };
  $('gc2-suspended').hidden = true;
  pendingSend = null;
  profile = null;
  profileReady = false;
  notified.clear();
  rooms = [];
  restoreUnread();
  updateName();
  drawRooms();
  if (!uid) {
    await loadControl();
    return;
  }
  await refreshAccess();
  if (epoch !== authEpoch) return;
  if (access.suspended) {
    profileReady = true;
    await loadControl();
    return;
  }
  const saved = await rpc('me');
  if (epoch !== authEpoch) return;
  profile = saved;
  profileReady = true;
  updateName();
  if (profile) await loadRooms();
  if (epoch !== authEpoch) return;
  stopControl = db.watchControl(() => loadControl().catch(report), state => {
    if (epoch !== authEpoch) return;
    controlSubscribed = state === 'SUBSCRIBED';
    if (controlSubscribed) loadControl().catch(report);
  });
  await loadControl();
}
async function ensureProfile(name) {
  if (namesInFlight) return namesInFlight;
  const create = async () => {
    rejectOffline();
    const previous = readLocal('had-identity');
    // Recheck storage inside the cross-tab lock, before creating an identity.
    let session = await db.session();
    if (session?.user.id === uid && access.suspended) {
      await refreshAccess();
      if (access.suspended) return false;
    }
    if (!session) {
      if (!name) throw new Error('Välj ditt namn först.');
      await loadControl();
      if (control.locked) throw new Error(control.message || 'Gruppchat är pausad.');
      if (previous && !confirm('Den gamla sessionen kan inte återställas. Skapa ett nytt konto på den här enheten?')) return false;
      session = await db.signIn(await captchaToken({ siteKey: sandbox?.turnstileSiteKey, target: $('captcha'), action: 'anonymous_signup' }));
      if (!session) throw new Error('Kunde inte starta sessionen.');
      writeLocal('had-identity', '1');
    }
    await useSession(session);
    if (uid !== session.user.id || access.suspended) return false;
    if (!profileReady) {
      const currentId = uid;
      const saved = await rpc('me');
      if (uid !== currentId) return false;
      profile = saved;
      profileReady = true;
    }
    if (!profile) {
      if (!name) throw new Error('Välj ditt namn först.');
      const currentId = uid;
      const saved = await rpc('profile', { p_name: name });
      if (uid !== currentId) return false;
      profile = saved;
    }
    writeLocal('had-identity', '1');
    updateName();
    await loadRooms();
    return true;
  };
  namesInFlight = (navigator.locks ? navigator.locks.request('gc2-register', create) : create()).finally(() => { namesInFlight = null; });
  return namesInFlight;
}
function drawRooms() {
  const saved = $('saved-chats');
  const tabs = $('room-tabs');
  saved.replaceChildren();
  tabs.replaceChildren();
  if (rooms.length) saved.append(node('div', 'hint', 'Dina sparade grupper'));
  for (const item of rooms) {
    const status = features.counts(item.id);
    const unreadCount = db.chatFeatures ? status?.unread || 0 : unread.get(item.id) || 0;
    const label = item.name + (unreadCount ? ' · ' + (unreadCount > 99 ? '99+' : unreadCount) + ' olästa' : '') +
      (status?.mentions ? ' · @ ' + status.mentions : '');
    const row = node('div', 'saved-chat');
    const open = button(label, () => openRoom(item.id));
    open.style.flex = '1';
    row.append(open, button('×', () => leave(item.id), 'remove'));
    saved.append(row);
    const tab = button(label, () => openRoom(item.id), 'room-tab' + (room?.id === item.id ? ' active' : ''));
    open.dataset.unread = tab.dataset.unread = String(unreadCount > 0);
    if (room?.id === item.id) tab.setAttribute('aria-current', 'true');
    tabs.append(tab);
  }
}
function remember(id) {
  if (notified.has(id)) return false;
  notified.add(id);
  if (notified.size > 2000) notified.delete(notified.values().next().value);
  return true;
}
async function loadRooms() {
  const epoch = authEpoch;
  const next = await rpc('rooms');
  if (epoch !== authEpoch) return;
  rooms = next;
  for (const [id, close] of roomWatches) {
    if (!rooms.some(item => item.id === id)) {
      close();
      roomWatches.delete(id);
    }
  }
  for (const item of rooms) {
    if (!roomWatches.has(item.id)) roomWatches.set(item.id, db.watchRoom(item.id, receive, state => {
      if (state === 'SUBSCRIBED') features.queueCounts();
      if (room?.id !== item.id || !view) return;
      if (state === 'SUBSCRIBED') void syncView();
      else if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(state)) report('Realtidsanslutningen bröts. Chatten försöker återansluta.', 'connection');
    }));
  }
  drawRooms();
  features.queueCounts();
}
function receive(row, event) {
  if (row.message_channel === 'chat' && (event === 'INSERT' || row.deleted)) features.queueCounts();
  if (view?.room === row.room_id && view.channel === row.message_channel) {
    if (view.loadingInitial) {
      if ((view.buffer.get(row.id)?.revision ?? 0) <= row.revision) view.buffer.set(row.id, row);
    }
    else if (event === 'INSERT' || view.rows.has(row.id)) {
      const pinnedChanged = row.pinned || view.rows.get(row.id)?.pinned || row.deleted;
      const savedAnchor = nearBottom() ? null : anchor();
      merge(view, [row], { live: true });
      restoreAnchor(savedAnchor);
      void fillReplies(view).catch(report);
      if (event === 'UPDATE' && pinnedChanged) refreshPinned().catch(report);
    } else if (event === 'UPDATE') {
      if (view.refs.has(row.id)) {
        const previous = view.refs.get(row.id);
        if (previous.revision <= row.revision) {
          view.refs.set(row.id, row);
          repaintReplies(view, row.id);
        }
      }
      refreshPinned().catch(report);
    }
  }
  if (event !== 'INSERT' || row.author_id === uid || room?.id === row.room_id || !remember(row.id)) return;
  if (!db.chatFeatures) {
    unread.set(row.room_id, (unread.get(row.room_id) || 0) + 1);
    saveUnread();
    drawRooms();
  }
  if (readLocal('notifications') === 'on' && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification(rooms.find(r => r.id === row.room_id)?.name || 'Gruppchat', { body: row.image_path ? '🖼️ Bild' : row.text || 'Nytt meddelande' }); } catch {}
  }
}
function resetRoom() {
  dm.close();
  opening++;
  clearStatus();
  room = null;
  view = null;
  members = [];
  online = new Set();
  presence?.close();
  presence = null;
  stopTyping?.();
  stopTyping = null;
  features.reset();
  for (const id of dialogIds) $(id).hidden = true;
  $('chat-screen').classList.remove('active');
  $('join-screen').classList.add('active');
  clearMessages();
  older.hidden = true;
  $('input').value = '';
  releaseImages();
  cancelReply();
}
async function readRoom(id) {
  return rpc('room_state', { p_room: id });
}
function applyRoomState(state) {
  room = state.room;
  const index = rooms.findIndex(item => item.id === room.id);
  if (index >= 0 && rooms[index].name !== room.name) {
    rooms[index] = room;
    drawRooms();
  }
  members = state.members;
  $('title').textContent = room.name;
  $('group-icon').textContent = room.icon || '💬';
  const accent = /^#[a-f0-9]{6}$/i.test(room.accent_color) ? room.accent_color : '#6c5ce7';
  document.documentElement.style.setProperty('--group-accent', accent);
  document.documentElement.style.setProperty('--primary', accent);
  $('info-name').textContent = room.name;
  $('info-owner').textContent = (room.icon || '💬') + ' · Ägare: ' + (members.filter(m => m.role === 'owner').map(m => m.display_name).join(', ') || 'Saknas');
  $('info-description').textContent = room.description || 'Ingen beskrivning.';
  $('info-code').textContent = room.code || '—';
  $('group-owner-customize').hidden = !owner();
  $('group-owner-tools').hidden = !canModerate();
  $('room-appearance-readonly').hidden = owner();
  $('info-copy').disabled = !room.code;
  $('share-group').hidden = $('copy').hidden = !room.code;
  paintMembers();
  applyControl(control);
}
async function refreshRoom() {
  const id = room?.id;
  const version = opening;
  if (!id || access.suspended) return;
  const state = await readRoom(id);
  if (version !== opening) return;
  if (!state) {
    resetRoom();
    await loadRooms();
    report('Du har inte längre tillgång till gruppen.');
    return;
  }
  const wasOwner = owner();
  applyRoomState(state);
  if (wasOwner !== owner() && view) {
    const savedAnchor = anchor();
    for (const row of view.rows.values()) paintRow(view, row);
    restoreAnchor(savedAnchor);
  }
}
async function openRoom(id) {
  dm.close();
  rejectOffline();
  if (room?.id === id && view?.channel === 'chat' && !view.loadFailed) return;
  const version = ++opening;
  $('chat-status').textContent = 'Öppnar gruppen…';
  $('chat-status').hidden = false;
  if (!room) {
    $('error').textContent = 'Öppnar gruppen…';
    $('error').hidden = false;
  }
  const initialPage = page({ room: id, channel: 'chat' }).then(rows => ({ rows }), error => ({ error }));
  let state;
  try { state = await readRoom(id); }
  catch (error) { if (version === opening) throw error; return; }
  if (version !== opening) return;
  if (!state) {
    resetRoom();
    await loadRooms();
    throw new Error('Du har inte längre tillgång till gruppen.');
  }
  clearStatus();
  presence?.close();
  stopTyping?.();
  online = new Set();
  applyRoomState(state);
  unread.delete(id);
  saveUnread();
  drawRooms();
  $('join-screen').classList.remove('active');
  $('chat-screen').classList.add('active');
  sendPresence();
  presence = db.watchPresence(id, uid, ids => {
    if (opening !== version) return;
    online = new Set(ids);
    paintMembers();
  });
  stopTyping = db.watchTyping?.(id, features.receiveTyping);
  await openView('chat', initialPage);
}
async function leave(id) {
  if (!confirm('Lämna gruppen?')) return;
  await rpc('leave', { p_room: id });
  if (room?.id === id) resetRoom();
  unread.delete(id);
  saveUnread();
  await loadRooms();
}
async function enter(create) {
  if (roomAction) return;
  roomAction = true;
  try {
    clearStatus();
    const name = $('username').value.trim();
    const code = $('room-code').value.trim().toUpperCase();
    if (!name && !profile) throw new Error('Välj ditt namn först.');
    if (!create && !code) throw new Error('Skriv in rumskoden.');
    if (!await ensureProfile(name)) return;
    const item = create
      ? await rpc('create', { p_id: crypto.randomUUID(), p_name: $('room-name').value.trim() || 'Ny grupp' })
      : await rpc('join', { p_code: code });
    await Promise.all([loadRooms(), openRoom(item.id)]);
  } finally { roomAction = false; }
}

function clearMessages() {
  for (const img of box.querySelectorAll('img')) imagesObserver.unobserve(img);
  box.replaceChildren(older);
}
function releaseImages() {
  for (const url of imageUrls) URL.revokeObjectURL(url);
  imageUrls.clear();
}
function resetScroll() {
  newCount = 0;
  $('new-messages-btn').hidden = true;
}
function bottom() {
  box.scrollTop = box.scrollHeight;
  resetScroll();
}
function nearBottom() {
  return box.scrollHeight - box.scrollTop - box.clientHeight < 100;
}
function anchor() {
  const top = box.getBoundingClientRect().top;
  for (const el of box.querySelectorAll('[data-message-id]')) {
    if (el.getBoundingClientRect().bottom > top) return { id: el.dataset.messageId, offset: el.getBoundingClientRect().top - top };
  }
  return null;
}
function restoreAnchor(saved) {
  const el = saved && view?.nodes.get(saved.id);
  if (el) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - saved.offset;
}
async function page(v, before = null) {
  return rpc('page', {
    p_room: v.room, p_channel: v.channel,
    p_cursor_at: before?.created_at ?? null, p_cursor_id: before?.id ?? null
  });
}
async function openView(channel, initialPage) {
  const v = { room: room.id, channel, rows: new Map(), nodes: new Map(), refs: new Map(), buffer: new Map(), oldest: null, newest: null, hasOlder: false, loadingInitial: true, openingUnread: true };
  view = v;
  features.reset();
  $('poll-open').hidden = !db.chatFeatures || channel !== 'chat';
  pendingSend = null;
  cancelReply();
  clearMessages();
  older.hidden = true;
  older.disabled = false;
  releaseImages();
  resetScroll();
  $('input').value = '';
  const schedule = channel === 'schedule';
  $('view-chat-btn').classList.toggle('active', !schedule);
  $('view-schedule-btn').classList.toggle('active', schedule);
  $('sidebar-mode-note').textContent = schedule ? 'Schema – bara bilder' : 'Online';
  for (const id of ['users', 'offline-members-tab', 'emoji-btn', 'input']) $(id).hidden = schedule;
  $('emoji-panel').hidden = true;
  $('schedule-only-hint').hidden = !schedule;
  $('form').querySelector('.send').hidden = schedule;
  $('form').classList.toggle('schedule-form', schedule);
  $('attach').title = schedule ? 'Lägg till schema-bild' : 'Skicka bild';
  $('attach').textContent = schedule ? '🗓️' : '📷';
  $('pinned-bar').hidden = true;
  applyControl(control);
  try {
    const result = initialPage ? await initialPage : { rows: await page(v) };
    if (result.error) throw result.error;
    const rows = result.rows;
    if (view !== v) return;
    v.oldest = cursor(rows.at(-1));
    v.newest = cursor(rows[0]);
    v.hasOlder = rows.length === PAGE_SIZE;
    older.hidden = !v.hasOlder;
    merge(v, [...rows, ...v.buffer.values()]);
    v.buffer.clear();
    v.loadingInitial = false;
    const positioned = await features.opened(v);
    if (view !== v) return;
    v.openingUnread = false;
    if (!positioned) bottom();
    features.reading();
    refreshPinned().catch(report);
    fillReplies(v).catch(report);
    // When the page starts before room state, also fetch any messages received in that interval.
    if (initialPage || v.needsSync) void syncView(Boolean(initialPage) && !v.needsSync);
  } catch (error) {
    if (view !== v) return;
    v.loadingInitial = false;
    v.loadFailed = true;
    report(error);
  }
}
async function loadOlder() {
  const v = view;
  if (!v?.hasOlder || v.loadingOlder || v.syncing) return;
  v.loadingOlder = true;
  older.disabled = true;
  try {
    const rows = await page(v, v.oldest);
    if (view !== v) return;
    const saved = anchor();
    v.oldest = cursor(rows.at(-1)) || v.oldest;
    v.hasOlder = rows.length === PAGE_SIZE;
    older.hidden = !v.hasOlder;
    merge(v, rows);
    restoreAnchor(saved);
    v.olderFailed = false;
    await fillReplies(v);
  } catch (error) {
    if (view === v) { v.olderFailed = true; throw error; }
  } finally {
    v.loadingOlder = false;
    if (view === v) {
      older.disabled = false;
      if (v.needsSync) void syncView();
    }
  }
}
async function syncView(initialCatchUp = false) {
  const v = view;
  if (!v || v.syncing) return;
  if (v.loadingOlder) { v.needsSync = true; return; }
  if (v.loadingInitial) { v.needsSync = true; return; }
  if (v.loadFailed) { await openView(v.channel); return; }
  v.syncing = true;
  v.needsSync = false;
  const saved = nearBottom() ? null : anchor();
  try {
    if (!initialCatchUp) {
      await Promise.all([refreshAccess(), refreshRoom()]);
    }
    if (view !== v) return;
    const boundary = v.oldest;
    let rows = await page(v);
    const newest = cursor(rows[0]);
    const initialBoundary = cursor(rows.at(-1));
    while (view === v) {
      merge(v, rows.filter(row => !v.oldest || compareMessages(row, v.oldest) >= 0 || v.rows.has(row.id)), { live: true });
      if (!boundary || rows.length < PAGE_SIZE || compareMessages(rows.at(-1), boundary) <= 0) break;
      rows = await page(v, cursor(rows.at(-1)));
    }
    if (view !== v) return;
    v.newest = newest || v.newest;
    if (!v.oldest && initialBoundary) v.oldest = initialBoundary;
    if (!boundary && rows.length === PAGE_SIZE) {
      v.hasOlder = true;
      older.hidden = false;
    }
    const ids = initialCatchUp ? [] : [...new Set([...v.rows.keys(), ...v.refs.keys()])];
    for (let i = 0; i < ids.length && view === v; i += PAGE_SIZE) {
      const batch = ids.slice(i, i + PAGE_SIZE);
      const refreshed = await rpc('message_refs', { p_room: v.room, p_ids: batch });
      if (view !== v) return;
      merge(v, refreshed, { live: true, existingOnly: true });
      const found = new Set(refreshed.map(row => row.id));
      for (const id of batch) {
        if (found.has(id)) continue;
        v.rows.delete(id);
        v.refs.delete(id);
        removeRow(v, id);
        repaintReplies(v, id);
      }
    }
    await fillReplies(v);
    if (view === v) {
      clearConnectionStatus();
      if (!initialCatchUp) await refreshPinned();
    }
  } catch (error) {
    if (view === v) report(error);
  } finally {
    if (view === v) restoreAnchor(saved);
    v.syncing = false;
  }
}
function removeRow(v, id) {
  const old = v.nodes.get(id);
  const oldImage = old?.querySelector('img');
  if (oldImage) {
    imagesObserver.unobserve(oldImage);
    if (oldImage.dataset.blob) {
      URL.revokeObjectURL(oldImage.dataset.blob);
      imageUrls.delete(oldImage.dataset.blob);
    }
  }
  old?.remove();
  v.nodes.delete(id);
}
function merge(v, rows, options = {}) {
  if (view !== v) return;
  const stick = options.live && nearBottom();
  let incoming = 0;
  const changed = new Set();
  const added = [];
  for (const row of rows) {
    if (v.channel === 'chat' && row.message_channel === 'chat' &&
      (!v.lastReadCandidate || compareMessages(row, v.lastReadCandidate) > 0)) v.lastReadCandidate = row;
    if (row.room_id !== v.room) continue;
    const previous = v.rows.get(row.id);
    const ref = v.refs.get(row.id);
    if (Math.max(previous?.revision ?? 0, ref?.revision ?? 0) > row.revision) continue;
    if (ref && ref.revision !== row.revision) {
      v.refs.set(row.id, row);
      changed.add(row.id);
    }
    if (row.message_channel !== v.channel || (options.existingOnly && !previous)) continue;
    if (previous?.revision === row.revision) continue;
    v.rows.set(row.id, row);
    changed.add(row.id);
    if (!previous && !row.deleted && (!v.newest || compareMessages(row, v.newest) > 0) && row.author_id !== uid) incoming++;
    paintRow(v, row);
    if (v.nodes.get(row.id) && !v.nodes.get(row.id).isConnected) added.push(row);
  }
  if (added.length) {
    const sequence = [...v.rows.values()].sort(compareMessages);
    let next = null;
    const additions = new Set(added.map(row => row.id));
    for (let i = sequence.length - 1; i >= 0; i--) {
      const row = sequence[i];
      const el = v.nodes.get(row.id);
      if (!el) continue;
      if (additions.has(row.id)) box.insertBefore(el, next);
      next = el;
    }
  }
  for (const id of changed) repaintReplies(v, id);
  if (v.firstUnread) features.divider(v);
  if (stick) bottom();
  else if (options.live && incoming) {
    newCount += incoming;
    $('new-messages-btn').textContent = '↓ ' + newCount + (newCount === 1 ? ' nytt meddelande' : ' nya meddelanden');
    $('new-messages-btn').hidden = false;
  }
  drawScheduleEmpty(v);
  features.reading();
}
function drawScheduleEmpty(v) {
  box.querySelector('.schedule-empty')?.remove();
  if (v.channel === 'schedule' && !v.nodes.size) box.append(node('div', 'schedule-empty', '🗓️ Inget schema uppladdat ännu.'));
}
function paintRow(v, row) {
  const next = v.nodes.get(row.id)?.nextSibling;
  const attached = v.nodes.get(row.id)?.parentNode === box;
  removeRow(v, row.id);
  if (row.deleted && v.channel === 'schedule') return;
  const mine = row.author_id === uid;
  const el = node('div', 'message' + (mine ? ' own' : '') + (v.channel === 'schedule' ? ' schedule-card' : ''));
  el.dataset.messageId = row.id;
  const hue = [...row.author_id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 0);
  el.style.setProperty('--msg-color', 'hsl(' + hue + ' 72% 62%)');
  const meta = node('div', 'meta');
  const author = row.display_name || 'Okänd';
  meta.append(mine || !db.chatFeatures ? node('span','name-color',mine?'Du':author) :
    button(author,()=>dm.fromGroup(row.author_id,author),'name-color gc24-name'), ' · ' + formatTime.format(new Date(row.created_at)));
  el.append(meta);
  if (row.pinned && !row.deleted) el.append(node('div', 'message-pinned-label', '📌 Fäst meddelande'));
  const bubble = node('div', 'bubble');
  if (row.reply_to && !row.deleted) {
    const preview = node('div', 'reply-box');
    preview.dataset.replyId = row.reply_to;
    fillReplyLabel(v, preview);
    bubble.append(preview);
  }
  if (row.deleted) bubble.append(node('i', '', 'Meddelandet har tagits bort'));
  else if (v.channel === 'chat' && row.text) {
    let remaining = [...row.text];
    let offset = 0;
    const chunks = [];
    for (const mention of row.mentions || []) {
      const length = [...mention.label].length + 1;
      chunks.push(remaining.slice(offset, mention.offset).join(''));
      chunks.push(node('mark', 'gc22-mention', '@' + mention.label));
      offset = mention.offset + length;
    }
    chunks.push(remaining.slice(offset).join(''));
    const parts = chunks.flatMap(chunk => typeof chunk === 'string' ? chunk.split(/(https?:\/\/[^\s]+)(?=\s|$)/i) : [chunk]);
    for (const part of parts) {
      if (typeof part !== 'string') { bubble.append(part); continue; }
      if (!/^https?:\/\//i.test(part)) { bubble.append(part); continue; }
      try {
        const link = node('a', 'link', part);
        link.href = new URL(part).href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        bubble.append(link);
      } catch { bubble.append(part); }
    }
  }
  if (!row.deleted) features.renderPoll(v,row,bubble);
  if (!row.deleted && row.image_path) {
    const img = node('img', 'image' + (v.channel === 'schedule' ? ' schedule-image' : ''));
    img.alt = 'Uppladdad bild';
    img.style.aspectRatio = '4 / 3';
    img.style.objectFit = 'contain';
    img.style.width = 'min(320px, 100%)';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.dataset.path = row.image_path;
    img.onclick = () => { if (img.src) window.open(img.src, '_blank', 'noopener,noreferrer'); };
    bubble.append(img);
    imagesObserver.observe(img);
  }
  el.append(bubble);
  if (!row.deleted) {
    const actions = node('div', 'msg-actions');
    if (v.channel === 'chat') {
      actions.append(button('↩ Svara', () => startReply(row), 'msg-action'));
      if (owner()) actions.append(button(row.pinned ? '📌 Lossa' : '📌 Fäst', () => messageAction(row, row.pinned ? 'unpin' : 'pin'), 'msg-action'));
    }
    if (!mine) actions.append(button('Rapportera', () => showReport(v, row, el), 'msg-action'));
    if (owner() || (mine && v.channel === 'chat')) actions.append(button('🗑 Ta bort', () => {
      if (confirm('Ta bort meddelandet?')) return messageAction(row, 'delete');
    }, 'msg-action'));
    el.append(actions);
  }
  v.nodes.set(row.id, el);
  if (attached) box.insertBefore(el, next);
}
const reportCategories = [
  ['harassment', 'Trakasserier'], ['spam', 'Skräppost'], ['privacy', 'Integritet'], ['other', 'Annat']
];
function showReport(v, row, message) {
  if (view !== v || row.author_id === uid || row.deleted) return;
  const previous = message.querySelector('.gc2-report');
  if (previous) { previous.querySelector('select')?.focus(); return; }
  const form = node('form', 'gc2-report');
  const label = node('label', '', 'Orsak');
  const choice = node('select');
  const empty = node('option', '', 'Välj kategori');
  empty.value = '';
  choice.required = true;
  choice.append(empty);
  for (const [value, name] of reportCategories) {
    const option = node('option', '', name);
    option.value = value;
    choice.append(option);
  }
  label.append(choice);
  const submit = node('button', 'btn secondary', 'Skicka rapport');
  form.append(label, submit, button('Avbryt', () => form.remove()));
  form.onsubmit = async event => {
    event.preventDefault();
    if (view !== v || !choice.value || submit.disabled) return;
    submit.disabled = true;
    try {
      await rpc('report', { p_room: v.room, p_message: row.id, p_category: choice.value });
      if (form.isConnected) form.replaceChildren(node('span', '', 'Rapporten är skickad.'));
    } catch (error) {
      if (form.isConnected) report(error);
    } finally { submit.disabled = false; }
  };
  message.append(form);
  choice.focus();
}
function fillReplyLabel(v, el) {
  const row = v.rows.get(el.dataset.replyId) || v.refs.get(el.dataset.replyId);
  el.textContent = row ? '↩ ' + (row.deleted ? 'Meddelandet har tagits bort' : row.display_name + ': ' + (row.text || 'Bild')) : '↩ Tidigare meddelande';
}
function repaintReplies(v, id) {
  for (const el of box.querySelectorAll('[data-reply-id]')) if (el.dataset.replyId === id) fillReplyLabel(v, el);
}
async function fillReplies(v) {
  if (!v || view !== v) return;
  v.requestedRefs ||= new Set();
  const ids = [...new Set([...v.rows.values()].map(row => row.reply_to))]
    .filter(id => id && !v.rows.has(id) && !v.refs.has(id) && !v.requestedRefs.has(id));
  for (const id of ids) v.requestedRefs.add(id);
  try {
    for (let i = 0; i < ids.length && view === v; i += PAGE_SIZE) {
      const rows = await rpc('message_refs', { p_room: v.room, p_ids: ids.slice(i, i + PAGE_SIZE) });
      if (view !== v) return;
      for (const row of rows) {
        if ((v.refs.get(row.id)?.revision ?? 0) > row.revision) continue;
        v.refs.set(row.id, row);
        repaintReplies(v, row.id);
      }
    }
  } catch (error) {
    for (const id of ids) v.requestedRefs.delete(id);
    if (view === v) throw error;
  }
}
const imagesObserver = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    imagesObserver.unobserve(target);
    db.image(target.dataset.path).then(url => {
      if (!target.isConnected) { URL.revokeObjectURL(url); return; }
      target.dataset.blob = url;
      imageUrls.add(url);
      target.src = url;
    }).catch(() => { target.alt = 'Bilden kunde inte hämtas'; });
  }
}, { root: box, rootMargin: '250px' });

function owner() { return room?.my_role === 'owner'; }
function canModerate() { return owner() || room?.my_role === 'moderator'; }
const roleLabels = { owner: 'Ägare', moderator: 'Moderator', member: 'Medlem' };
function paintMembers() {
  const present = members.filter(m => online.has(m.user_id) && m.moderation?.action !== 'kick');
  const absent = members.filter(m => !online.has(m.user_id) && m.moderation?.action !== 'kick');
  $('users').replaceChildren(...present.map(m => node('div', 'user', m.display_name + (m.user_id === uid ? ' (du)' : ''))));
  $('count').textContent = present.length + ' online';
  $('info-online').textContent = present.length;
  $('info-members').textContent = present.map(m => m.display_name).join(', ') || 'Ingen';
  $('info-offline-members').textContent = absent.map(m => m.display_name).join(', ') || 'Ingen är offline';
  $('offline-count').textContent = absent.length;
  $('sidebar-offline-users').replaceChildren(...absent.map(m => node('div', 'user', m.display_name)));
  const active = members.filter(m => m.moderation?.action !== 'kick');
  $('member-count-button').textContent = active.length + ' medlemmar · Visa alla';
  $('members-list').replaceChildren(...active.map(m => node('div', 'members-row', m.display_name + (m.role === 'owner' ? ' 👑 Gruppägare' : ''))));
  if (!$('group-info').hidden && !$('room-members').hidden) paintMemberTab();
}
function paintMemberTab() {
  const search = $('room-member-search').value.trim().toLocaleLowerCase('sv-SE');
  const role = $('room-member-role').value;
  const visible = members.filter(m => (!role || m.role === role) && m.display_name.toLocaleLowerCase('sv-SE').includes(search));
  const results = $('room-member-results');
  results.replaceChildren(...visible.map(m => {
    const row = node('div', 'gc21-member-row');
    row.append(node('span', '', m.display_name + (m.user_id === uid ? ' (du)' : '')),
      node('span', 'gc21-badge', (roleLabels[m.role] || m.role) + (online.has(m.user_id) ? ' · Online' : '')));
    return row;
  }));
  if (!visible.length) results.append(node('p', 'hint', 'Inga medlemmar matchar.'));
  const tools = $('group-owner-members');
  tools.replaceChildren();
  if (!canModerate()) return;
  for (const m of visible) {
    if (m.user_id === uid) continue;
    const rule = m.moderation;
    const timed = rule?.action === 'timeout' && Date.parse(rule.until_at) > Date.now();
    const kicked = rule?.action === 'kick';
    const row = node('div', 'moderation-row');
    row.append(node('span', '', m.display_name + (kicked ? ' · Borttagen' : timed ? ' · Timeout' : m.role === 'owner' ? ' · Ägare' : '')));
    if (m.role !== 'owner' && (owner() || m.role === 'member')) {
      const actions = node('span', 'admin-actions');
      if (timed || kicked) actions.append(button('↩ Återställ', () => moderate(m, 'restore')));
      if (!kicked) {
        if (owner() && !timed) actions.append(button(m.role === 'moderator' ? 'Ta bort moderatorroll' : 'Utse till moderator', () =>
          moderate(m, m.role === 'moderator' ? 'member' : 'moderator')));
        actions.append(button('⏱ Timeout', () => {
          const minutes = Number(prompt('Timeout i minuter (1–1440):', '5'));
          if (Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440) return moderate(m, 'timeout', minutes);
        }));
        actions.append(button('🚫 Ta bort', () => { if (confirm('Ta bort ' + m.display_name + ' från gruppen?')) return moderate(m, 'kick'); }, 'btn danger'));
      }
      row.append(actions);
    }
    tools.append(row);
  }
}
async function moderate(member, action, minutes = null) {
  await rpc('moderate', { p_room: room.id, p_user: member.user_id, p_action: action, p_minutes: minutes });
  await refreshRoom();
}
let roomTabSerial = 0;
async function selectRoomTab(id, focus = false) {
  const serial = ++roomTabSerial;
  for (const tab of $('room-info-tabs').querySelectorAll('[role=tab]')) {
    const selected = tab.getAttribute('aria-controls') === id;
    $(tab.getAttribute('aria-controls')).hidden = !selected;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected && focus) tab.focus();
  }
  if (id === 'room-members') paintMemberTab();
  if (id === 'room-settings') paintRoomSettings();
  if (id !== 'room-stats' || !room) return;
  const roomId = room.id;
  const target = $('room-stat-chart');
  target.textContent = 'Hämtar gruppaktivitet…';
  try {
    const data = await rpc('room_activity', { p_room: roomId, p_days: Number($('room-stat-period').value) });
    if (serial !== roomTabSerial || room?.id !== roomId) return;
    target.replaceChildren(activityChart(data, 'Meddelanden'), activityChart(data, 'Deltagare', 'writers'));
  } catch (error) {
    if (serial === roomTabSerial && room?.id === roomId) target.textContent = error.message || 'Gruppaktivitet kunde inte hämtas.';
  }
}
function paintRoomSettings() {
  const host = $('room-settings-content');
  host.replaceChildren();
  if (!room) return;
  const id = room.id;
  const update = async (action, value = null) => {
    await rpc('room_settings', { p_room: id, p_action: action, p_value: value });
    if (room?.id !== id) return;
    if (action === 'archive') { resetRoom(); await loadRooms(); return; }
    await Promise.all([refreshRoom(), loadRooms()]);
    if (room?.id === id && !$('room-settings').hidden) paintRoomSettings();
  };
  if (!owner()) {
    host.append(node('p', '', room.rules || 'Gruppen har inga skrivna regler.'), node('p', 'hint',
      room.slow_seconds ? 'Långsamt läge: ' + room.slow_seconds + ' sekunder.' : 'Långsamt läge är av.'));
    return;
  }
  const rules = node('textarea'); rules.maxLength = 1000; rules.value = room.rules || '';
  const slow = node('input'); slow.type = 'number'; slow.min = '0'; slow.max = '300'; slow.value = room.slow_seconds || '0';
  const label = (title, input) => { const out = node('label', '', title); out.append(input); return out; };
  const owners = node('select');
  for (const m of members.filter(m => m.user_id !== uid && !m.moderation)) {
    const option = node('option', '', m.display_name); option.value = m.user_id; owners.append(option);
  }
  host.className = 'gc21-controls gc21-settings';
  host.append(label('Gruppregler', rules), button('Spara gruppregler', () => update('rules', rules.value)),
    label('Långsamt läge i sekunder (0–300)', slow), button('Spara intervall', () => {
      if (!slow.checkValidity() || slow.value === '') throw new Error('Ange ett heltal mellan 0 och 300.');
      return update('slow', Number(slow.value));
    }), button(room.join_locked ? 'Tillåt nya medlemmar' : 'Lås för nya medlemmar', () => update('lock', !room.join_locked)),
    button('Byt rumskod', () => { if (confirm('Byta rumskod? Den tidigare koden slutar gälla.')) return update('rotate'); }),
    label('Ny gruppägare', owners), button('Överlåt gruppägarskap', () => {
      if (owners.value && confirm('Överlåta gruppägarskapet till den valda medlemmen?')) return update('transfer', owners.value);
    }), button('Arkivera gruppen', () => {
      if (confirm('Arkivera gruppen? Innehållet bevaras och administratören kan återställa gruppen.')) return update('archive');
    }, 'btn danger'));
}
async function roomInfo() {
  if (!room) return;
  $('group-info').hidden = false;
  void selectRoomTab('room-overview', true);
  paintMembers();
  const id = room.id;
  const epoch = authEpoch;
  const cached = roomStats.get(id);
  const showStats = stats => {
    $('stat-messages').textContent = stats?.messages ?? '…';
    $('stat-images').textContent = stats?.images ?? '…';
    $('stat-writers').textContent = stats?.writers ?? '…';
  };
  showStats(cached?.data);
  $('stat-created').textContent = new Date(room.created_at).toLocaleDateString('sv-SE');
  if (cached?.expires > Date.now()) return;
  const pending = cached?.pending || rpc('stats', { p_room: id });
  roomStats.set(id, { ...cached, pending });
  try {
    const stats = await pending;
    if (epoch !== authEpoch) return;
    roomStats.set(id, { data: stats, expires: Date.now() + 15000 });
    if (room?.id === id && !$('group-info').hidden) showStats(stats);
  } catch (error) {
    if (epoch !== authEpoch) return;
    roomStats.delete(id);
    if (room?.id === id && !$('group-info').hidden) throw error;
  }
}
async function customize() {
  if (!owner()) return;
  const id = room.id;
  await rpc('customize', {
    p_room: id, p_name: $('customize-name').value.trim(), p_icon: $('customize-icon').value.trim(),
    p_color: $('customize-color').value, p_description: $('customize-description').value.trim()
  });
  if (room?.id === id) {
    $('group-customize-modal').hidden = true;
    await refreshRoom();
  }
  await loadRooms();
}
function cancelReply() {
  reply = null;
  $('replying').hidden = true;
}
function startReply(row) {
  reply = row;
  $('replying-name').textContent = row.author_id === uid ? 'dig' : row.display_name;
  $('replying').hidden = false;
  $('input').focus();
}
async function messageAction(row, action) {
  const v = view;
  if (!v || row.room_id !== v.room) return;
  const saved = await rpc('message_action', { p_room: row.room_id, p_id: row.id, p_action: action });
  if (view === v) {
    const savedAnchor = anchor();
    merge(v, [saved], { existingOnly: true });
    restoreAnchor(savedAnchor);
    await refreshPinned();
  }
}
async function refreshPinned() {
  const v = view;
  const token = ++pinnedVersion;
  if (!v || v.channel !== 'chat') return;
  const rows = await rpc('pinned', { p_room: v.room });
  if (view !== v || token !== pinnedVersion) return;
  const bar = $('pinned-bar');
  bar.replaceChildren();
  bar.hidden = !rows.length;
  if (!rows.length) return;
  bar.append(node('div', 'pinned-head', '📌 FÄSTA MEDDELANDEN'));
  for (const row of rows) {
    const item = node('div', 'pinned-item');
    item.append(button(row.display_name + ': ' + (row.text || '🖼️ Bild'), () => {
      if (view !== v) return;
      if (!v.nodes.has(row.id)) merge(v, [row]);
      v.nodes.get(row.id)?.scrollIntoView({ block: 'center' });
    }, 'pinned-jump'));
    if (owner()) item.append(button('Lossa', () => messageAction(row, 'unpin'), 'pinned-unpin'));
    bar.append(item);
  }
}
async function send(file = null) {
  if (sending || !view || !uid || control.locked || access.suspended || timedOut()) return;
  const v = view;
  const from = uid;
  const input = $('input');
  const visibleText = input.value.trim();
  const text = file || v.channel === 'schedule' ? null : db.chatFeatures ? features.messageText() : visibleText;
  if (!file && !text) return;
  if (file && (!['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'].includes(file.type) || file.size > 8 * 1024 * 1024)) {
    throw new Error('Välj en JPEG-, PNG-, WebP-, GIF- eller AVIF-bild på högst 8 MB.');
  }
  rejectOffline();
  sending = true;
  $('form').setAttribute('aria-busy', 'true');
  $('send-state').textContent = file ? 'Laddar upp bild…' : 'Skickar…';
  try {
    const previous = pendingSend;
    const replyId = file ? null : reply?.id ?? null;
    const same = previous?.view === v && previous.text === text && previous.reply === replyId &&
      (previous.file === file || (file && previous.file?.name === file.name && previous.file?.size === file.size &&
        previous.file?.lastModified === file.lastModified && previous.file?.type === file.type));
    let retry = same;
    if (retry && file && previous.file !== file) {
      const oldBytes = new Uint8Array(await previous.file.arrayBuffer());
      const newBytes = new Uint8Array(await file.arrayBuffer());
      retry = oldBytes.every((byte, i) => byte === newBytes[i]);
    }
    const draft = retry ? previous : { view: v, text, file, reply: replyId, id: crypto.randomUUID(), uploaded: false };
    if (uid !== from || view !== v) return;
    pendingSend = draft;
    const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
    const path = file ? [v.room, from, draft.id + '.' + extensions[file.type]].join('/') : null;
    if (file && !draft.uploaded) {
      await db.upload(path, file);
      draft.uploaded = true;
    }
    if (uid !== from || view !== v) return;
    let row;
    try {
      row = await rpc('send', { p_id: draft.id, p_room: v.room, p_channel: v.channel, p_text: text, p_reply: replyId, p_image: path });
    } catch (error) {
      if (view === v) {
        const failed = new Error('Sändningen kunde inte bekräftas. Försök igen med samma meddelande. ' + (error.message || ''));
        failed.code = error.code;
        report(failed);
      }
      return;
    }
    if (pendingSend === draft) pendingSend = null;
    if (view !== v) return;
    merge(v, [row], { live: true });
    if (!file && input.value.trim() === visibleText) { input.value = ''; features.clearDraft(); }
    if (reply?.id === replyId) cancelReply();
    clearStatus();
  } finally {
    sending = false;
    $('form').removeAttribute('aria-busy');
    $('send-state').textContent = '';
  }
}

function handle(id, event, fn) {
  $(id).addEventListener(event, e => Promise.resolve().then(() => fn(e)).catch(report));
}
function closeDialog(dialog, close) {
  handle(close, 'click', () => { $(dialog).hidden = true; });
  handle(dialog, 'click', e => { if (e.target === $(dialog)) $(dialog).hidden = true; });
}
for (const tab of document.querySelectorAll('.tab')) {
  tab.onclick = () => {
    for (const item of document.querySelectorAll('.tab,.tab-content')) item.classList.remove('active');
    tab.classList.add('active');
    $(tab.dataset.tab + '-tab').classList.add('active');
  };
}
handle('create-btn', 'click', () => enter(true));
handle('join-btn', 'click', () => enter(false));
for (const id of ['back', 'all-chats', 'moderation-home']) handle(id, 'click', () => { resetRoom(); drawRooms(); });
handle('leave-group', 'click', () => { if (room) return leave(room.id); });
for (const channel of ['chat', 'schedule']) handle('view-' + channel + '-btn', 'click', () => {
  if (room && (view?.channel !== channel || view.loadFailed)) return openView(channel);
});
handle('older', 'click', loadOlder);
box.addEventListener('scroll', () => {
  features.reading();
  if (nearBottom()) resetScroll();
  if (box.scrollTop < 90 && view?.hasOlder && !view.loadFailed && !view.olderFailed) {
    loadOlder().catch(report);
  }
});
$('form').addEventListener('submit', event => { event.preventDefault(); send().catch(report); });
for (const id of ['attach', 'attach2', 'feature-image']) handle(id, 'click', () => $('file').click());
handle('file', 'change', async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (file) await send(file);
});
handle('cancel-reply', 'click', cancelReply);
handle('new-messages-btn', 'click', () => features.jump(view));
handle('settings-btn', 'click', () => { $('settings-modal').hidden = false; });
handle('change-name-btn', 'click', async () => {
  const name = prompt('Nytt visningsnamn (max 20 tecken):', profile?.display_name || '')?.trim();
  if (!name || name === profile?.display_name) return;
  if (name.length > 20) throw new Error('Namnet får ha högst 20 tecken.');
  const id = uid;
  const saved = await rpc('profile', { p_name: name });
  if (id !== uid) return;
  profile = saved;
  updateName();
  await refreshRoom();
});
handle('group-info-btn', 'click', roomInfo);
handle('member-count-button', 'click', () => selectRoomTab('room-members', true));
handle('info-copy', 'click', async () => { if (room?.code) await navigator.clipboard.writeText(room.code); });
handle('room-member-search', 'input', paintMemberTab);
handle('room-member-role', 'change', paintMemberTab);
handle('room-stat-period', 'change', () => selectRoomTab('room-stats'));
const roomTabs = [...$('room-info-tabs').querySelectorAll('[role=tab]')];
for (const tab of roomTabs) tab.addEventListener('click', () => void selectRoomTab(tab.getAttribute('aria-controls')));
$('room-info-tabs').addEventListener('keydown', event => {
  const index = roomTabs.indexOf(event.target);
  if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? roomTabs.length - 1
    : (index + (event.key === 'ArrowRight' ? 1 : -1) + roomTabs.length) % roomTabs.length;
  void selectRoomTab(roomTabs[next].getAttribute('aria-controls'), true);
});
$('group-info').addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    $('group-info').hidden = true;
    $('group-info-btn').focus();
  }
});
handle('customize-group-btn', 'click', () => {
  if (!owner()) return;
  $('customize-name').value = room.name;
  $('customize-icon').value = room.icon;
  $('customize-color').value = room.accent_color;
  $('customize-description').value = room.description || '';
  $('group-customize-modal').hidden = false;
  paintCustomization();
});
function paintCustomization() {
  $('customize-name-preview').textContent = $('customize-name').value || 'Grupp';
  $('customize-icon-preview').textContent = $('customize-icon').value || '💬';
  $('customize-color-value').textContent = $('customize-color').value;
  $('customize-icon-preview').style.background = $('customize-color').value;
}
for (const id of ['customize-name', 'customize-icon', 'customize-color']) handle(id, 'input', paintCustomization);
handle('customize-save', 'click', customize);
for (const [dialog, close] of [
  ['settings-modal', 'settings-close'], ['group-info', 'group-info-close'], ['members-modal', 'members-modal-close'],
  ['group-customize-modal', 'group-customize-close']
]) closeDialog(dialog, close);
for (const id of ['admin-start-btn', 'admin-open-btn', 'lock-admin-btn', 'gc2-suspended-admin']) {
  handle(id, 'click', async () => (await import('./admin.js?v=2.4.2')).openAdmin());
}
handle('gc2-suspended-check', 'click', refreshAccess);
document.addEventListener('gc2-control-changed', () => loadControl().catch(report));
handle('copy', 'mouseenter', () => { $('code').textContent = room?.code || '••••••'; });
handle('copy', 'mouseleave', () => { $('code').textContent = '••••••'; });
handle('copy', 'click', async () => {
  if (room?.code) {
    await navigator.clipboard.writeText(room.code);
    $('code').textContent = 'Kopierad!';
  }
});
handle('share-group', 'click', async () => {
  if (!room?.code) return;
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', room.code);
  try {
    if (navigator.share) await navigator.share({ title: room.name, url: url.href });
    else await navigator.clipboard.writeText(url.href);
  } catch (error) {
    if (error.name !== 'AbortError') prompt('Kopiera gruppens länk:', url.href);
  }
});
function toggleFullscreen() {
  return document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
}
for (const id of ['fullscreen', 'feature-fullscreen']) handle(id, 'click', toggleFullscreen);
for (const emoji of ['😀', '😃', '😄', '😁', '😂', '🙂', '😉', '😊', '😎', '😍', '🥰', '😭', '😡', '😱', '🤔', '👍', '👎', '❤️', '💯', '🔥', '🎉', '👋', '🙌', '🤣', '😴']) {
  $('emoji-list').append(button(emoji, () => {
    if ($('input').value.length + emoji.length <= 1000) $('input').value += emoji;
    $('input').focus();
  }, ''));
}
handle('emoji-btn', 'click', () => { $('emoji-panel').hidden = !$('emoji-panel').hidden; });
handle('emoji-close', 'click', () => { $('emoji-panel').hidden = true; });
handle('feature-btn', 'click', () => { $('feature-menu').hidden = !$('feature-menu').hidden; });
function syncNotifyToggle() {
  const enabled = readLocal('notifications') === 'on';
  $('notify-toggle').checked = enabled;
  $('notify-status').textContent = enabled ? 'På' : 'Av';
}
async function setNotifications(enabled) {
  try {
    if (enabled && (!('Notification' in window) || await Notification.requestPermission() !== 'granted')) {
      throw new Error('Webbläsaren tillåter inte notiser.');
    }
    writeLocal('notifications', enabled ? 'on' : 'off');
  } finally { syncNotifyToggle(); }
}
handle('notify-toggle', 'change', () => setNotifications($('notify-toggle').checked));
handle('feature-notify', 'click', () => setNotifications(true));
syncNotifyToggle();

function showAnnouncement(value) {
  $('global-announcement-text').textContent = value || '';
  $('global-announcement').classList.toggle('visible', Boolean(value));
}
handle('announcement-expand', 'click', () => $('global-announcement-text').classList.toggle('expanded'));
window.addEventListener('offline', () => report('Du är offline. Dina inmatningar finns kvar.', 'connection'));
window.addEventListener('online', () => {
  loadControl().catch(report);
  if (view) void syncView();
  else if (profile) refreshAccess().then(() => !access.suspended && loadRooms()).then(clearConnectionStatus).catch(report);
  else db.session().then(useSession).catch(report);
});
let hiddenAt = document.hidden ? Date.now() : 0;
document.addEventListener('visibilitychange', () => {
  presence?.visible(!document.hidden);
  features.renderTyping();
  if (document.hidden) { hiddenAt = Date.now(); return; }
  features.queueCounts();
  features.reading();
  if (view && hiddenAt && Date.now() - hiddenAt >= 10000) void syncView();
  hiddenAt = 0;
});
let refreshingState = false;
setInterval(async () => {
  if (document.hidden || !navigator.onLine || refreshingState) return;
  refreshingState = true;
  try {
    const transition = Date.parse(control.next_transition);
    await Promise.all([uid && refreshAccess(), room && refreshRoom(),
      (!stopControl || !controlSubscribed || transition <= Date.now()) && loadControl()]);
  } catch (error) { report(error); }
  finally { refreshingState = false; }
}, 20000);

$('dev-mode').textContent = deployment.statusLabel;
function sendPresence() {
  if (!uid || !profile || document.hidden || !navigator.onLine || access.suspended) return;
  void rpc('presence_touch').catch(error => console.warn('Närvarostatus kunde inte uppdateras:', error.code || error.name));
}
setInterval(sendPresence, 60000);
document.addEventListener('visibilitychange', sendPresence);
db.authChanged((event, session) => {
  if (event === 'SIGNED_OUT' && uid) {
    useSession(null).catch(report);
    report('Sessionen har försvunnit. Välj ett namn för att skapa en ny identitet.');
  } else if (session?.user.id !== uid && session) useSession(session).catch(report);
});
try {
  const s = await db.session();
  if (s) await useSession(s);
  else {
    await loadControl();
    if (readLocal('had-identity')) report('Sessionen har försvunnit. Välj ett namn för att skapa en ny identitet.');
  }
} catch (error) { report(error); }
const shared = new URLSearchParams(location.search).get('room');
if (shared) {
  $('room-code').value = shared.toUpperCase().slice(0, 8);
  if (profile) enter(false).catch(report);
}
