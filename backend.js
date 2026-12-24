import { deployment } from './config.js?v=2.3';

export const PAGE_SIZE = 50;

function timeKey(value) {
  // Date alone loses the microseconds that Postgres uses to order the cursor.
  const fraction = /\.(\d+)/.exec(value)?.[1] || '';
  return Date.parse(value) * 1000 + Number(fraction.padEnd(6, '0').slice(3, 6));
}

export function compareMessages(a, b) {
  return timeKey(a.created_at) - timeKey(b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function cursor(row) {
  return row ? { created_at: row.created_at, id: row.id } : null;
}

export async function connect(config) {
  if (!config && deployment.loadChatDemo) return deployment.loadChatDemo();
  if (!config || config.url !== deployment.allowedUrl || !validClientKey(config)) {
    throw new Error('Supabase-konfigurationen är ogiltig för den här versionen.');
  }
  if (deployment.requireCaptcha && !config.turnstileSiteKey) {
    throw new Error('Registreringskontrollen saknas. Kontakta administratören.');
  }
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/+esm');
  const db = createClient(config.url, config.publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'gruppchat-v2-dev-' + new URL(config.url).hostname }
  });
  const result = async (request) => {
    const { data, error } = await request;
    if (error) throw error;
    return data;
  };
  return {
    chatFeatures: true,
    session: async () => (await result(db.auth.getSession())).session,
    async signIn(captchaToken) {
      if (deployment.requireCaptcha && !captchaToken) throw new Error('Registreringskontrollen måste slutföras.');
      return (await result(db.auth.signInAnonymously({ options: { captchaToken } }))).session;
    },
    authChanged: callback => db.auth.onAuthStateChange((event, session) => setTimeout(() => callback(event, session), 0)),
    rpc: (name, args) => result(db.rpc(name, args)),
    async upload(path, file) {
      const bucket = db.storage.from('gc2-images');
      try {
        await result(bucket.upload(path, file, { contentType: file.type, upsert: false }));
      } catch (error) {
        // The upload can commit even if the response is lost. Confirm the exact file before retrying the message.
        if (String(error.statusCode ?? error.status) !== '409') throw error;
        const existing = await result(bucket.download(path));
        if (existing.size !== file.size) throw error;
        const left = new Uint8Array(await existing.arrayBuffer());
        const right = new Uint8Array(await file.arrayBuffer());
        if (!left.every((byte, i) => byte === right[i])) throw error;
      }
    },
    image: async (path) => URL.createObjectURL(await result(db.storage.from('gc2-images').download(path))),
    dmUpload: (path, file) => result(db.storage.from('gc24-private').upload(path,file,{ contentType:file.type,upsert:false })),
    dmImage: async path => URL.createObjectURL(await result(db.storage.from('gc24-private').download(path))),
    watchDM(thread,receive,status) {
      const source={schema:'public',table:'gc2_dm',filter:'thread=eq.'+thread};
      const channel=db.channel('dm-'+thread)
        .on('postgres_changes',{...source,event:'INSERT'},event=>receive(event.new))
        .on('postgres_changes',{...source,event:'UPDATE'},event=>receive(event.new))
        .subscribe(status);
      return ()=>db.removeChannel(channel);
    },
    watchControl(callback, status) {
      const ch = db.channel('gc2-control').on('postgres_changes', {
        event: 'UPDATE', schema: 'public', table: 'gc2_control', filter: 'id=eq.1'
      }, () => callback()).subscribe(status);
      return () => db.removeChannel(ch);
    },
    watchRoom(room, receive, status) {
      const ch = db.channel('gc2-messages-' + room).on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'gc2_messages', filter: 'room_id=eq.' + room
      }, event => receive(event.new, 'INSERT')).on('postgres_changes', {
        event: 'UPDATE', schema: 'public', table: 'gc2_messages', filter: 'room_id=eq.' + room
      }, event => receive(event.new, 'UPDATE')).subscribe(status);
      return () => db.removeChannel(ch);
    },
    watchTyping(room, receive) {
      const source = { schema: 'public', table: 'gc2_typing', filter: 'room_id=eq.' + room };
      const ch = db.channel('gc22-typing-' + room)
        .on('postgres_changes', { ...source, event: 'INSERT' }, event => receive(event.new))
        .on('postgres_changes', { ...source, event: 'UPDATE' }, event => receive(event.new))
        .subscribe();
      return () => db.removeChannel(ch);
    },
    watchPresence(room, uid, receive) {
      const ch = db.channel('gc2-presence:' + room, { config: { private: true, presence: { key: uid } } })
        .on('presence', { event: 'sync' }, () => receive(Object.keys(ch.presenceState())))
        .subscribe(status => { if (status === 'SUBSCRIBED' && !document.hidden) ch.track({ online: true }); });
      return {
        visible: show => show ? ch.track({ online: true }) : ch.untrack(),
        close: () => db.removeChannel(ch)
      };
    }
  };
}

export function validClientKey(config) {
  return config.publishableKey?.startsWith('sb_publishable_') ||
    (deployment.localIntegration === true && config.url === 'http://127.0.0.1:54321' && /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(config.publishableKey));
}
