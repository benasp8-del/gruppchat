import { deployment, sandbox } from './config.js?v=2.3';
import { validClientKey } from './backend.js?v=2.4.2';

export async function connectAdmin() {
  if (!sandbox && deployment.loadAdminDemo) return deployment.loadAdminDemo();
  if (!sandbox || sandbox.url !== deployment.allowedUrl || !validClientKey(sandbox)) {
    throw new Error('Adminpanelen har en ogiltig projektkonfiguration.');
  }
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/+esm');
  const db = createClient(sandbox.url, sandbox.publishableKey, {
    auth: {
      persistSession: true, autoRefreshToken: true, detectSessionInUrl: false,
      storageKey: 'gruppchat-v2-admin-' + new URL(sandbox.url).hostname
    }
  });
  async function result(request) {
    const { data, error } = await request;
    if (error) throw error;
    return data;
  }
  return {
    session: async () => (await result(db.auth.getSession())).session,
    signIn(email, password, captchaToken) {
      if (deployment.requireCaptcha && !captchaToken) throw new Error('Turnstile-kontrollen måste slutföras.');
      return result(db.auth.signInWithPassword({ email, password, options: { captchaToken } }));
    },
    signOut: () => result(db.auth.signOut({ scope: 'local' })),
    status: () => result(db.rpc('gc2_admin_status')),
    rpc: (name, args) => result(db.rpc('gc2_admin_' + name, args)),
    assurance: () => result(db.auth.mfa.getAuthenticatorAssuranceLevel()),
    factors: async () => (await result(db.auth.mfa.listFactors())).totp,
    verify: (factorId, code) => result(db.auth.mfa.challengeAndVerify({ factorId, code })),
    enroll: () => result(db.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Gruppchat Admin' })),
    unenroll: factorId => result(db.auth.mfa.unenroll({ factorId })),
    changed(callback) {
      return db.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED') {
          setTimeout(() => callback(event, session), 0);
        }
      });
    }
  };
}
