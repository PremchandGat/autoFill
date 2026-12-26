// The server every shop uses. The key is the public one (row level security
// guards the data), never the service role key.
export const SUPABASE_URL = 'https://iyttgillvcfhurjjjeps.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_MFqDfaCmw0ci53WfnVKjuw_chHPJc--';

// Shown to shops on the plan screen: they write here to get a plan without paying online.
export const SUPPORT_EMAIL = 'premchandg278@gmail.com';

// Settings kept in chrome.storage.local.
const DEFAULTS = {
  speed: 'normal',          // 'normal' | 'fast' | 'instant'
  trustedTyping: 'ask',     // 'ask' | 'auto' | 'off'  (real keystrokes through chrome.debugger)
  keepFullAadhaar: false,   // false: full number kept only until the browser closes
  docRetentionDays: 30,
  customerRetentionDays: 365,
  autoScan: true,
  serviceChargeDefault: '',
};

// Only the settings above: older versions also saved a mode, a server address and an AI key.
export async function getConfig() {
  const { eafConfig } = await chrome.storage.local.get('eafConfig');
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, eafConfig?.[k] ?? v]));
}

export async function setConfig(patch) {
  const cfg = { ...(await getConfig()), ...patch };
  await chrome.storage.local.set({ eafConfig: cfg });
  return cfg;
}
