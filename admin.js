import { connectAdmin } from './admin-backend.js';
import { deployment, sandbox } from './config.js';
import { captchaToken } from './turnstile.js';

const $ = id => document.getElementById(id);
const modal = $('admin-modal');
const page = $('admin-page');
const authBox = $('admin-auth');
const nav = $('admin-nav');
const titles = {
  overview: 'Översikt', users: 'Användare', rooms: 'Grupper', stats: 'Statistik',
  supabase: 'Supabase', moderation: 'Moderering', audit: 'Aktivitetslogg', settings: 'Inställningar'
};
const numbers = new Intl.NumberFormat('sv-SE');
const dates = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short' });
const LIMIT = 25;
let backendPromise;
let authVersion = 0;
let version = 0;
let currentPage = 'overview';
let activeSession;
let adminExpiresAt;
let adminExpiryTimer;
let previousFocus;
const lists = {
  users: { search: '', offset: 0 },
  rooms: { search: '', offset: 0 },
  moderation: { status: 'open', offset: 0 },
  audit: { offset: 0 }
};

function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}
function action(text, fn, className = 'btn secondary') {
  const button = el('button', text, className);
  button.type = 'button';
  button.onclick = async () => {
    button.disabled = true;
    try { await fn(); } catch (error) { feedback(error.message || String(error), true); }
    finally { button.disabled = false; }
  };
  return button;
}
function field(name, control) {
  const label = el('label', name);
  label.append(control);
  return label;
}
function input(type, value = '') {
  const x = el('input');
  x.type = type;
  x.value = value;
  return x;
}
function select(options) {
  const x = el('select');
  for (const [value, name] of options) {
    const option = el('option', name);
    option.value = value;
    x.append(option);
  }
  return x;
}
function panel(title, ...children) {
  const x = el('section', '', 'gc2-panel');
  x.append(el('h3', title), ...children);
  return x;
}
function feedback(message = '', error = false) {
  const x = $('admin-feedback');
  x.textContent = message;
  x.dataset.error = String(error);
  x.hidden = !message;
}
function heading(name) { page.replaceChildren(el('h2', name)); }
function count(value) {
  return value == null || value === '' || !Number.isFinite(Number(value)) ? '—' : numbers.format(Number(value));
}
function time(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? dates.format(date) : '—';
}
function bytes(value) {
  return value == null || !Number.isFinite(Number(value)) ? '—' : numbers.format(Number(value) / 1048576) + ' MiB';
}
function records(value, key) {
  const rows = Array.isArray(value) ? value : value?.[key] ?? value?.items ?? value?.rows ?? value?.data;
  if (!Array.isArray(rows)) throw new Error('Servern returnerade ingen lista för ' + key + '.');
  return rows;
}
function table(headers, rows, empty) {
  if (!rows.length) return el('p', empty, 'hint');
  const wrap = el('div', '', 'gc2-table');
  const t = el('table');
  const head = t.createTHead().insertRow();
  for (const title of headers) {
    const th = el('th', title);
    th.scope = 'col';
    head.append(th);
  }
  const body = t.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const value of row) tr.insertCell().append(value instanceof Node ? value : String(value ?? '—'));
  }
  wrap.append(t);
  return wrap;
}
async function backend() {
  backendPromise ||= connectAdmin().catch(error => { backendPromise = null; throw error; });
  return backendPromise;
}
async function rpc(name, args) {
  try {
    return await (await backend()).rpc(name, args);
  } catch (error) {
    if (activeSession && (error.code === '42501' || Number(error.status) === 401)) {
      const status = await (await backend()).status();
      if (status?.is_admin !== true) await authorize();
    }
    throw error;
  }
}
function armAdminExpiry(expiresAt) {
  clearTimeout(adminExpiryTimer);
  adminExpiresAt = expiresAt;
  if (Number.isFinite(Date.parse(expiresAt))) {
    adminExpiryTimer = setTimeout(() => {
      if (!modal.hidden) authorize().catch(error => feedback(error.message, true));
    }, Math.max(1000, Date.parse(expiresAt) - Date.now() + 1000));
  }
}
function showAuth() {
  version++;
  activeSession = null;
  armAdminExpiry(null);
  page.replaceChildren();
  $('admin-workspace').hidden = true;
  $('admin-signout').hidden = true;
  authBox.hidden = false;
}
function showWorkspace() {
  authBox.replaceChildren();
  authBox.hidden = true;
  $('admin-workspace').hidden = false;
  $('admin-signout').hidden = false;
}
function authForm() {
  showAuth();
  const email = input('email');
  email.required = true;
  email.autocomplete = 'username';
  const password = input('password');
  password.required = true;
  password.autocomplete = 'current-password';
  const submit = el('button', 'Logga in', 'btn');
  const form = el('form', '', 'gc2-auth-form');
  const captchaHost = el('div');
  form.append(el('h2', 'Administratörsinloggning'), el('p', deployment.adminLoginHelp),
    field('E-post', email), field('Lösenord', password), captchaHost, submit);
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    feedback();
    try {
      const token = await captchaToken({ siteKey: sandbox?.turnstileSiteKey, target: captchaHost, action: 'admin_signin' });
      if (modal.hidden || !form.isConnected) return;
      await (await backend()).signIn(email.value.trim(), password.value, token);
      password.value = '';
      await authorize();
    } catch (error) {
      password.value = '';
      feedback(error.message || String(error), true);
    } finally { submit.disabled = false; }
  };
  authBox.replaceChildren(form);
  email.focus();
}
async function authorize() {
  const serial = ++authVersion;
  showAuth();
  authBox.replaceChildren(el('p', 'Kontrollerar adminbehörighet…'));
  const server = await backend();
  const session = await server.session();
  if (serial !== authVersion || modal.hidden) return;
  if (!session) { authForm(); return; }
  if (session.user.is_anonymous || !session.user.email_confirmed_at) {
    await server.signOut();
    authForm();
    feedback('Admin kräver ett verifierat e-postkonto.', true);
    return;
  }
  const levels = await server.assurance();
  if (serial !== authVersion || modal.hidden) return;
  if (levels.nextLevel === 'aal2' && levels.currentLevel !== 'aal2') {
    const factors = await server.factors();
    if (serial !== authVersion || modal.hidden) return;
    const verified = factors.find(f => f.status === 'verified');
    if (!verified) throw new Error('Ingen verifierad autentiseringsapp hittades.');
    showMfa(verified.id);
    return;
  }
  const status = await server.status();
  if (serial !== authVersion || modal.hidden) return;
  if (status?.is_admin !== true) {
    await server.signOut();
    authForm();
    feedback(status?.reason === 'session_expired'
      ? 'Adminsessionens 14 dagar har gått ut. Logga in igen.'
      : 'Kontot saknar giltig adminbehörighet.', true);
    return;
  }
  activeSession = session;
  armAdminExpiry(status.expires_at);
  showWorkspace();
  await openPage(currentPage);
}
function showMfa(id) {
  const code = input('text');
  code.inputMode = 'numeric';
  code.autocomplete = 'one-time-code';
  code.pattern = '[0-9]{6}';
  code.required = true;
  const verify = el('button', 'Verifiera kod', 'btn');
  const form = el('form', '', 'gc2-auth-form');
  form.append(el('h2', 'Verifiera inloggningen'), field('Sexsiffrig kod från autentiseringsappen', code), verify);
  form.onsubmit = async event => {
    event.preventDefault();
    verify.disabled = true;
    try {
      await (await backend()).verify(id, code.value);
      feedback();
      await authorize();
    } catch (error) { feedback(error.message, true); }
    finally { verify.disabled = false; }
  };
  authBox.replaceChildren(form);
  $('admin-signout').hidden = false;
  code.focus();
}
function close() {
  authVersion++;
  modal.hidden = true;
  showAuth();
  authBox.replaceChildren();
  feedback();
  if (previousFocus?.isConnected && !previousFocus.closest('[hidden]')) previousFocus.focus();
}
export async function openAdmin() {
  if (!modal.hidden) return;
  previousFocus = document.activeElement;
  if (previousFocus?.id === 'admin-open-btn') {
    $('settings-modal').hidden = true;
    previousFocus = $('settings-btn');
  }
  modal.hidden = false;
  feedback();
  try {
    const server = await backend();
    if (!server.observed) {
      server.observed = true;
      server.changed((event, session) => {
        if (modal.hidden) return;
        if (!session || event === 'USER_UPDATED') authorize().catch(error => feedback(error.message, true));
      });
    }
    await authorize();
  } catch (error) {
    authForm();
    feedback(error.message, true);
  }
}
$('admin-close').onclick = close;
modal.addEventListener('keydown', event => {
  if (event.key === 'Escape') { close(); return; }
  if (event.key !== 'Tab') return;
  const items = [...modal.querySelectorAll('button,input,textarea,select,a[href]')]
    .filter(x => !x.disabled && x.getClientRects().length);
  if (!items.length) return;
  if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1).focus(); }
  else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0].focus(); }
});
$('admin-signout').onclick = async () => {
  try {
    await (await backend()).signOut();
    authForm();
    feedback('Administratörssessionen är utloggad.');
  } catch (error) { feedback(error.message, true); }
};

function confirmation(host, title, description, submit, reasonRequired = false, extra = []) {
  host.replaceChildren();
  const form = el('form');
  const reason = el('textarea');
  reason.maxLength = 200;
  reason.required = reasonRequired;
  if (reasonRequired) reason.minLength = 1;
  form.append(...extra);
  if (reasonRequired) form.append(field('Orsak (1–200 tecken)', reason));
  const buttons = el('div', '', 'gc2-row');
  const yes = el('button', 'Bekräfta', 'btn danger');
  buttons.append(yes, action('Avbryt', () => host.replaceChildren()));
  form.append(buttons);
  const card = panel(title, el('p', description), form);
  card.classList.add('gc2-confirm');
  host.append(card);
  form.onsubmit = async event => {
    event.preventDefault();
    if (reasonRequired && !reason.value.trim()) { feedback('Ange en orsak.', true); return; }
    yes.disabled = true;
    try {
      await submit(reason.value.trim());
      host.replaceChildren();
    } catch (error) { feedback(error.message || String(error), true); }
    finally { yes.disabled = false; }
  };
  (extra[0]?.querySelector('input,select') || (reasonRequired ? reason : yes)).focus();
}
function toolbar(state, kind, key = 'search') {
  const row = el('form', '', 'gc2-row');
  const query = input('search', state[key]);
  const b = el('button', 'Sök', 'btn secondary');
  query.placeholder = kind;
  row.append(field(kind, query), b);
  row.onsubmit = event => {
    event.preventDefault();
    state[key] = query.value.trim();
    state.offset = 0;
    void openPage(currentPage);
  };
  return row;
}
function pagination(state, rows, result) {
  const bar = el('div', '', 'gc2-row');
  const prev = action('Föregående', () => { state.offset -= LIMIT; return openPage(currentPage); });
  prev.disabled = state.offset === 0;
  const next = action('Nästa', () => { state.offset += LIMIT; return openPage(currentPage); });
  next.disabled = typeof result?.has_more === 'boolean' ? !result.has_more
    : result?.total != null ? state.offset + rows.length >= Number(result.total) : rows.length < LIMIT;
  bar.append(prev, el('span', rows.length ? (state.offset + 1) + '–' + (state.offset + rows.length) : 'Inga träffar'), next);
  return bar;
}
function loadOverview() {
  return rpc('overview');
}
async function loadSection(key) {
  switch (key) {
    case 'overview': case 'stats': case 'supabase': return await loadOverview();
    case 'users': return await rpc('users', { p_search: lists.users.search || null, p_limit: LIMIT, p_offset: lists.users.offset });
    case 'rooms': return await rpc('rooms', { p_search: lists.rooms.search || null, p_limit: LIMIT, p_offset: lists.rooms.offset });
    case 'moderation': return await rpc('reports', { p_status: lists.moderation.status, p_limit: LIMIT, p_offset: lists.moderation.offset });
    case 'audit': return await rpc('audit', { p_limit: LIMIT, p_offset: lists.audit.offset });
    default: return null;
  }
}
async function openPage(key) {
  if (!activeSession || modal.hidden) return;
  currentPage = key;
  const serial = ++version;
  feedback();
  for (const button of nav.children) {
    const selected = button.dataset.page === key;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-current', selected ? 'page' : 'false');
  }
  heading(titles[key]);
  page.append(el('p', 'Hämtar uppgifter…', 'hint'));
  try {
    const data = await loadSection(key);
    if (serial !== version) return;
    heading(titles[key]);
    renderers[key](data);
  } catch (error) {
    if (serial !== version) return;
    heading(titles[key]);
    page.append(action('Försök igen', () => openPage(key)));
    feedback(error.message || String(error), true);
  }
}
for (const [key, title] of Object.entries(titles)) {
  const button = action(title, () => openPage(key), 'admin-nav-item');
  button.dataset.page = key;
  nav.append(button);
}
function metrics(source, entries) {
  const grid = el('div', '', 'gc2-grid');
  for (const [key, label] of entries) {
    const block = el('div', '', 'gc2-panel gc2-stat');
    block.append(el('b', count(source?.[key])), el('span', label));
    grid.append(block);
  }
  return grid;
}
const entries = [
  ['users', 'Användare'], ['rooms', 'Grupper'], ['archived_rooms', 'Arkiverade grupper'],
  ['messages', 'Meddelanden'], ['active_messages', 'Aktiva meddelanden'], ['images', 'Bilder'],
  ['open_reports', 'Öppna rapporter'], ['suspended_users', 'Avstängda användare']
];
function chart(data) {
  const dayKey = day => String(day.date ?? day.day ?? '');
  const days = Array.isArray(data) ? [...data].sort((a, b) => dayKey(a).localeCompare(dayKey(b))).slice(-7) : [];
  if (!days.length) return el('p', 'Servern returnerade ingen daglig statistik.', 'hint');
  const values = days.map(d => Number(d.count ?? d.messages ?? d.message_count));
  const max = Math.max(1, ...values.filter(Number.isFinite));
  const list = el('div', '', 'gc2-chart');
  days.forEach((day, i) => {
    const row = el('div', '', 'gc2-chart-row');
    const track = el('div', '', 'gc2-track');
    track.setAttribute('aria-hidden', 'true');
    const bar = el('span', '', 'gc2-bar');
    bar.style.width = (Number.isFinite(values[i]) ? values[i] / max * 100 : 0) + '%';
    track.append(bar);
    row.append(el('span', day.date ?? day.day ?? '—'), track, el('span', count(values[i])));
    list.append(row);
  });
  return list;
}
async function controlAction(name, args, expected, success) {
  await rpc(name, args);
  const state = await loadOverview();
  if (!expected(state.control)) throw new Error('Serverns status kunde inte bekräfta ändringen.');
  document.dispatchEvent(new Event('gc2-control-changed'));
  if (!modal.hidden && currentPage === 'overview' && activeSession) {
    heading(titles.overview);
    overviewPage(state);
    feedback(success);
  }
}
function overviewPage(data) {
  const c = data.control;
  const message = input('text', c?.message ?? '');
  const announcement = el('textarea', c?.announcement ?? '');
  announcement.maxLength = 500;
  const confirmHost = el('div');
  const toggle = action(c?.locked ? 'Återgå till normalt' : 'Pausa hela chatten', () => {
    if (typeof c?.locked !== 'boolean') throw new Error('Pausstatus saknas från servern.');
    const locked = !c.locked;
    const text = message.value.trim();
    confirmation(confirmHost, locked ? 'Pausa chatten' : 'Återuppta chatten',
      locked ? 'Servern stoppar nya skrivningar under pausen.' : 'Användare kan skriva igen.', () =>
      controlAction('set_pause', { p_locked: locked, p_message: text }, result => result?.locked === locked, locked ? 'Chatten är pausad.' : 'Chatten är igång.'));
  }, c?.locked ? 'btn' : 'btn danger');
  const publish = text => confirmation(confirmHost, text ? 'Publicera globalt meddelande' : 'Ta bort globalt meddelande',
    text || 'Meddelandet försvinner för alla.', () => controlAction('set_announcement', { p_announcement: text },
      result => (result?.announcement ?? '') === text, text ? 'Meddelandet är publicerat.' : 'Meddelandet är borttaget.'));
  page.append(metrics(data, entries), panel('Meddelanden de senaste sju dagarna', chart(data.daily_messages)),
    panel('Serverkontroll', el('p', c?.locked === true ? 'Chatten är pausad.' : c?.locked === false ? 'Chatten är igång.' : 'Pausstatus saknas.'),
      field('Pausmeddelande', message), toggle),
    panel('Globalt meddelande', field('Meddelande till alla', announcement),
      action('Publicera', () => {
        if (!announcement.value.trim()) throw new Error('Skriv ett meddelande först.');
        publish(announcement.value.trim());
      }, 'btn'), action('Ta bort', () => publish(''))), confirmHost);
}

function activeSuspension(row) {
  const rule = row.suspension;
  if (typeof row.suspended === 'boolean') return row.suspended;
  if (typeof row.is_suspended === 'boolean') return row.is_suspended;
  if (rule?.active === false) return false;
  const until = row.suspended_until ?? row.until_at ?? rule?.until_at;
  return until ? Date.parse(until) > Date.now() : Boolean(rule);
}
function usersPage(data) {
  const state = lists.users;
  const rows = records(data, 'users');
  const detail = el('div');
  page.append(toolbar(state, 'Sök användare'), detail, table(
    ['Namn och användar-ID', 'Grupper', 'Meddelanden', 'Registrerad', 'Status', 'Åtgärd'],
    rows.map(row => {
      const id = row.user_id ?? row.id;
      const name = row.display_name ?? row.username ?? 'Okänt namn';
      const identity = el('div', name);
      identity.append(el('br'), el('code', id || '—'));
      const suspended = activeSuspension(row);
      const until = row.until_at ?? row.suspended_until ?? row.suspension?.until_at;
      const toggle = action(suspended ? 'Återställ' : 'Stäng av', () => {
        if (!id) throw new Error('Användar-ID saknas.');
        const minutes = input('number');
        minutes.min = '1';
        minutes.max = '10080';
        confirmation(detail, suspended ? 'Återställ användare' : 'Stäng av användare', name + ' · ' + id, async reason => {
          await rpc('suspend', { p_user: id, p_action: suspended ? 'restore' : 'suspend',
            p_minutes: !suspended && minutes.value ? Number(minutes.value) : null, p_reason: reason });
          if (currentPage === 'users') { await openPage('users'); feedback('Avstängningsstatus uppdaterad.'); }
        }, true, suspended ? [] : [field('Minuter (valfritt, tomt betyder tills vidare)', minutes)]);
      });
      return [identity, count(row.group_count ?? row.room_count ?? row.rooms_count ?? row.rooms), count(row.message_count ?? row.messages_count ?? row.messages),
        time(row.created_at ?? row.registered_at), suspended ? until ? 'Till ' + time(until) : 'Tills vidare' : 'Aktiv', toggle];
    }), 'Inga användare matchar sökningen.'), pagination(state, rows, data));
}
function roomsPage(data) {
  const state = lists.rooms;
  const rows = records(data, 'rooms');
  const detail = el('div');
  const serial = version;
  let requestNo = 0;
  const memberRequests = new Map();
  function loadMembers(id) {
    if (!memberRequests.has(id)) {
      memberRequests.set(id, rpc('room_members', { p_room: id }).then(result => records(result, 'members')).catch(error => {
        memberRequests.delete(id);
        throw error;
      }));
    }
    return memberRequests.get(id);
  }
  async function showOwners(queue) {
    // The rooms RPC omits owner fields. Limit concurrent membership requests to the visible page.
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (serial === version && queue.length) {
        const { id, cell } = queue.shift();
        try {
          const members = await loadMembers(id);
          if (serial !== version) return;
          const names = members.filter(member => member.role === 'owner').map(member => member.display_name || member.user_id);
          cell.textContent = names.join(', ') || 'Ingen ägare';
        } catch {
          if (serial === version) cell.textContent = 'Kunde inte hämta ägare';
        }
      }
    }));
  }
  const ownerCells = [];
  page.append(toolbar(state, 'Sök grupper'), detail, table(
    ['Grupp', 'Medlemmar', 'Meddelanden', 'Ägare', 'Status', 'Åtgärder'],
    rows.map(row => {
      const id = row.room_id ?? row.id;
      const archived = row.archived === true || row.is_archived === true || Boolean(row.archived_at);
      const controls = el('div', '', 'gc2-row');
      const ownerCell = el('span', 'Hämtar ägare…');
      ownerCells.push({ id, cell: ownerCell });
      controls.append(action('Medlemmar', async () => {
        const request = ++requestNo;
        const members = await loadMembers(id);
        if (serial !== version || request !== requestNo) return;
        detail.replaceChildren(panel('Medlemmar i ' + row.name, table(['Namn', 'Användar-ID', 'Roll'],
          members.map(member => [member.display_name, el('code', member.user_id), member.role === 'owner' ? 'Ägare' : member.role]), 'Gruppen har inga registrerade medlemmar.')));
      }), action(archived ? 'Återställ' : 'Arkivera', () => {
        requestNo++;
        confirmation(detail, archived ? 'Återställ gruppen' : 'Arkivera gruppen',
          row.name + '. Meddelandena bevaras.', async reason => {
            await rpc('archive_room', { p_room: id, p_archived: !archived, p_reason: reason });
            if (currentPage === 'rooms') { await openPage('rooms'); feedback(archived ? 'Gruppen är återställd.' : 'Gruppen är arkiverad.'); }
          }, true);
      }));
      return [row.name, count(row.member_count ?? row.members_count ?? row.members), count(row.message_count ?? row.messages_count ?? row.messages),
        ownerCell, archived ? 'Arkiverad' : 'Aktiv', controls];
    }), 'Inga grupper matchar sökningen.'), pagination(state, rows, data));
  void showOwners(ownerCells);
}
const categories = { harassment: 'Trakasserier', spam: 'Skräppost', privacy: 'Integritet', other: 'Annat' };
const reportStates = { open: 'Öppna', dismissed: 'Avvisade', removed: 'Borttagna', all: 'Alla' };
function moderationPage(data) {
  const state = lists.moderation;
  const rows = records(data, 'reports');
  const detail = el('div');
  const filter = select(Object.entries(reportStates));
  filter.value = state.status;
  filter.onchange = () => {
    state.status = filter.value;
    state.offset = 0;
    void openPage('moderation');
  };
  const serial = version;
  let requestNo = 0;
  page.append(field('Rapportstatus', filter), detail, table(['Kategori', 'Grupp', 'Tid', 'Status', 'Granskning'], rows.map(row => [
    categories[row.category] ?? row.category,
    row.room_name ?? row.room_id,
    time(row.created_at ?? row.reported_at),
    reportStates[row.status] ?? row.status,
    action('Granska rapport', async () => {
      const id = row.report_id ?? row.id;
      const request = ++requestNo;
      detail.replaceChildren(el('p', 'Hämtar rapporterat meddelande…'));
      const result = await rpc('review_report', { p_report: id });
      if (serial !== version || request !== requestNo) return;
      const msg = result?.message ?? result?.reported_message ?? result;
      const text = typeof msg === 'string' ? msg : msg?.text ?? msg?.message_text ?? result?.message_text;
      const hasImage = msg?.has_image || msg?.image_path || msg?.image || result?.has_image;
      const choice = el('div');
      const info = hasImage ? el('p', '📎 Rapporterad bild') : el('p', 'Ingen bild registrerad.');
      const review = panel('Rapporterat meddelande', el('p', text || 'Meddelandet saknar tillgänglig text.'), info);
      if ((result?.report?.status ?? result?.status ?? row.status) === 'open') {
        for (const [kind, label] of [['dismiss', 'Avvisa rapport'], ['remove', 'Ta bort meddelandet']]) {
          review.append(action(label, () => confirmation(choice, label, 'Åtgärden registreras i aktivitetsloggen.', async reason => {
            await rpc('resolve_report', { p_report: id, p_action: kind, p_reason: reason });
            if (currentPage === 'moderation') { await openPage('moderation'); feedback('Rapporten är hanterad.'); }
          }, true), kind === 'remove' ? 'btn danger' : 'btn secondary'));
        }
      }
      detail.replaceChildren(review, choice);
    })
  ]), 'Inga rapporter med vald status.'), pagination(state, rows, data));
}
function auditPage(data) {
  const rows = records(data, 'audit');
  page.append(table(['Tid', 'Administratör', 'Åtgärd', 'Mål', 'Information'], rows.map(row => [
    time(row.created_at ?? row.at),
    el('code', row.admin_id ?? row.admin_user_id ?? row.actor_id ?? '—'),
    row.action,
    [row.target_type, row.target_id ?? row.target].filter(Boolean).join(' · ') || '—',
    el('pre', typeof (row.details ?? row.metadata) === 'string' ? (row.details ?? row.metadata)
      : JSON.stringify(row.details ?? row.metadata ?? {}, null, 2))
  ]), 'Aktivitetsloggen är tom.'), pagination(lists.audit, rows, data));
}
function settingsPage() {
  const detail = el('div');
  const factorDetail = el('div');
  const serial = version;
  page.append(panel('Administratörskonto', el('p', activeSession.user.email || 'Verifierat konto'),
    ...(adminExpiresAt ? [el('p', 'Adminsessionen gäller till ' + time(adminExpiresAt) + '.')] : []),
    action('Visa tvåfaktorsstatus', async () => {
      const server = await backend();
      const factors = await server.factors();
      if (serial !== version) return;
      const verified = factors.filter(f => f.status === 'verified');
      factorDetail.replaceChildren(el('p', verified.length ? 'En verifierad autentiseringsapp är kopplad.' : 'Ingen verifierad autentiseringsapp är kopplad.'));
      if (verified.length) return;
      factorDetail.append(action('Lägg till autentiseringsapp', async () => {
        const factor = await server.enroll();
        if (serial !== version) {
          await server.unenroll(factor.id);
          return;
        }
        const code = input('text');
        code.inputMode = 'numeric';
        code.autocomplete = 'one-time-code';
        factorDetail.replaceChildren(el('p', 'Lägg in nyckeln manuellt i din autentiseringsapp. Ange sedan koden från appen.'),
          el('p', factor.totp.secret), field('Kod från appen', code), action('Verifiera', async () => {
            if (!/^\d{6}$/.test(code.value)) throw new Error('Ange sex siffror.');
            await server.verify(factor.id, code.value);
            if (serial === version) factorDetail.replaceChildren(el('p', 'Autentiseringsappen är verifierad.'));
          }, 'btn'), action('Avbryt', async () => {
            await server.unenroll(factor.id);
            if (serial === version) factorDetail.replaceChildren();
          }));
      }));
    }), factorDetail),
    panel('Hard Clean · förhandsgranskning',
      el('p', 'Hämta antalet poster som skulle beröras av en framtida rensning.'),
      action('Hämta förhandsgranskning', async () => {
        const data = await rpc('clean_preview');
        if (serial !== version) return;
        detail.replaceChildren(metrics(data, [
          ['profiles', 'Användare'], ['rooms', 'Grupper'], ['memberships', 'Medlemskap'],
          ['messages', 'Meddelanden'], ['storage_objects', 'Bilder'], ['reports', 'Rapporter']
        ]));
      }), detail));
}
const renderers = {
  overview: overviewPage, users: usersPage, rooms: roomsPage, moderation: moderationPage, audit: auditPage, settings: settingsPage,
  stats(data) {
    page.append(metrics(data, entries), panel('Meddelanden de senaste sju dagarna', chart(data.daily_messages)));
  },
  supabase(data) {
    page.append(panel('Anslutet projekt', el('p', deployment.projectLabel),
      el('p', 'Översiktsdata hämtad från gc2_admin_overview.')),
      panel('Registrerade bildobjekt', el('p', count(data.images) + ' bilder · ' + bytes(data.image_bytes)),
        el('p', 'Storleken avser registrerade bildobjekt. Projektets totala användning och kvoter visas i Supabase Dashboard.')));
  }
};
