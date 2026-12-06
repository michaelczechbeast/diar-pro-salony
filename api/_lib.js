// Společné funkce pro serverové části plateb. Tajné klíče jsou jen v proměnných prostředí Vercelu.
const crypto = require('crypto');
const env = process.env;
const SUPA_URL = () => (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SUPA_KEY = () => env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || '';
const STRIPE_KEY = () => env.STRIPE_SECRET_KEY || '';
const STRIPE_BASE = () => env.STRIPE_API_BASE || 'https://api.stripe.com';

function configured() { return !!(SUPA_URL() && SUPA_KEY() && STRIPE_KEY()); }

function send(res, status, obj) { res.setHeader('Cache-Control', 'no-store'); res.status(status).json(obj); }

// Čte tělo přímo z proudu. Na req.body nesahá, protože Vercel by ho rozparsoval a podpis Stripe by neseděl.
function readRaw(req) {
  return new Promise((resolve, reject) => {
    let d = ''; req.setEncoding('utf8');
    req.on('data', c => { d += c; if (d.length > 1e6) reject(new Error('too big')); });
    req.on('end', () => resolve(d)); req.on('error', reject);
  });
}
async function readJson(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  const t = typeof b === 'string' ? b : Buffer.isBuffer(b) ? b.toString('utf8') : await readRaw(req);
  try { return JSON.parse(t || '{}'); } catch { return {}; }
}

// Supabase REST se service role (jen na serveru)
async function db(path, { method = 'GET', body, prefer } = {}) {
  const h = { apikey: SUPA_KEY(), Authorization: 'Bearer ' + SUPA_KEY(), 'Content-Type': 'application/json' };
  if (prefer) h.Prefer = prefer;
  const r = await fetch(SUPA_URL() + '/rest/v1/' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  if (!r.ok) { const e = new Error('db ' + r.status + ' ' + t); e.status = r.status; e.body = j; throw e; }
  return j;
}
async function userFromReq(req) {
  const a = req.headers.authorization || ''; const tok = a.startsWith('Bearer ') ? a.slice(7) : '';
  if (!tok) return null;
  const r = await fetch(SUPA_URL() + '/auth/v1/user', { headers: { apikey: SUPA_KEY(), Authorization: 'Bearer ' + tok } });
  if (!r.ok) return null; return r.json();
}

// Stripe API (form-encoded), volitelně za připojený účet salonu
function enc(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? prefix + '[' + k + ']' : k;
    if (typeof v === 'object') enc(v, key, out); else out.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(v)));
  }
  return out;
}
async function stripe(method, path, params, account) {
  const h = { Authorization: 'Bearer ' + STRIPE_KEY(), 'Content-Type': 'application/x-www-form-urlencoded', 'Stripe-Version': '2024-06-20' };
  if (account) h['Stripe-Account'] = account;
  const q = params ? enc(params).join('&') : '';
  const url = STRIPE_BASE() + path + (method === 'GET' && q ? '?' + q : '');
  const r = await fetch(url, { method, headers: h, body: method === 'GET' ? undefined : q });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error('stripe ' + r.status + ' ' + (j.error && j.error.message)); e.status = r.status; e.stripe = j.error; throw e; }
  return j;
}
function verifySig(raw, header, secret, tolerance = 300) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map(x => x.split('=')).filter(x => x.length === 2).map(([k, v]) => [k, v]));
  const sigs = header.split(',').filter(x => x.startsWith('v1=')).map(x => x.slice(3));
  const t = +parts.t; if (!t || Math.abs(Date.now() / 1000 - t) > tolerance) return false;
  const exp = crypto.createHmac('sha256', secret).update(t + '.' + raw, 'utf8').digest('hex');
  return sigs.some(s => s.length === exp.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(exp)));
}
function origin(req) {
  if (env.APP_URL) return env.APP_URL.replace(/\/$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host; const proto = req.headers['x-forwarded-proto'] || 'https';
  return proto + '://' + host;
}

// Vystavení poukázky po zaplacení (opakované volání nic nezdvojí)
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function code(prefix) {
  const b = crypto.randomBytes(6); let s = ''; for (const x of b) s += ALPH[x % ALPH.length];
  return prefix + '-' + s.slice(0, 3) + s.slice(3);
}
function prefixOf(name) {
  const p = String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (p.replace(/^SALON/, '') || p || 'POUK').slice(0, 5);
}
async function fulfill(session, salon) {
  if (session.payment_status !== 'paid') return null;
  const m = session.metadata || {};
  if (m.salon_id !== salon.id) throw new Error('salon mismatch');
  const exist = await db('vouchers?select=token,code&stripe_session=eq.' + encodeURIComponent(session.id));
  if (exist && exist[0]) return exist[0];
  const months = Math.min(36, Math.max(1, +m.valid_months || 12));
  const d = new Date(); d.setMonth(d.getMonth() + months);
  const row = { salon_id: salon.id, kind: m.kind === 'service' ? 'service' : 'amount', title: m.title || 'Dárková poukázka',
    amount: Math.round((session.amount_total || 0) / 100), buyer_name: m.buyer_name || '', buyer_email: (session.customer_details && session.customer_details.email) || session.customer_email || '',
    recipient: m.recipient || '', message: m.message || '', stripe_session: session.id, valid_until: d.toISOString().slice(0, 10) };
  for (let i = 0; i < 5; i++) {
    try {
      const r = await db('vouchers?on_conflict=stripe_session&select=token,code', { method: 'POST', body: { ...row, code: code(prefixOf(salon.name)) }, prefer: 'resolution=ignore-duplicates,return=representation' });
      if (r && r[0]) return r[0];
      const again = await db('vouchers?select=token,code&stripe_session=eq.' + encodeURIComponent(session.id)); if (again && again[0]) return again[0];
    } catch (e) { if (e.status !== 409) throw e; }
  }
  throw new Error('code collision');
}

module.exports = { configured, send, readRaw, readJson, db, userFromReq, stripe, verifySig, origin, fulfill, prefixOf, env };
