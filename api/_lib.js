// Společné funkce pro serverové části plateb (GoPay, Comgate).
// Tajné klíče jsou jen v proměnných prostředí Vercelu, hesla k branám firem jsou v databázi šifrovaná.
const crypto = require('crypto');
const env = process.env;
const SUPA_URL = () => (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SUPA_KEY = () => env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || '';
// Klíč pro šifrování hesel k branám. Když není zvlášť nastavený PAY_ENC_KEY, odvodí se z tajného klíče Supabase,
// který je jen na serveru. (Při jeho výměně musí firmy údaje k bráně zadat znovu.)
const ENC_KEY = () => env.PAY_ENC_KEY || ((env.SUPABASE_JWT_SECRET || SUPA_KEY()) ? 'diar-pay-enc:' + (env.SUPABASE_JWT_SECRET || SUPA_KEY()) : '');

function configured() { return !!(SUPA_URL() && SUPA_KEY() && ENC_KEY().length >= 16); }
function send(res, status, obj) { res.setHeader('Cache-Control', 'no-store'); res.status(status).json(obj); }

function readRaw(req) {
  return new Promise((resolve, reject) => {
    let d = ''; req.setEncoding('utf8');
    req.on('data', c => { d += c; if (d.length > 1e6) reject(new Error('too big')); });
    req.on('end', () => resolve(d)); req.on('error', reject);
  });
}
async function readBody(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  const t = typeof b === 'string' ? b : Buffer.isBuffer(b) ? b.toString('utf8') : await readRaw(req);
  try { return JSON.parse(t || '{}'); } catch { return Object.fromEntries(new URLSearchParams(t || '')); }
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
function origin(req) {
  if (env.APP_URL) return env.APP_URL.replace(/\/$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host; const proto = req.headers['x-forwarded-proto'] || 'https';
  return proto + '://' + host;
}

// Šifrování hesel k bránám (AES-256-GCM)
const key = () => crypto.createHash('sha256').update(ENC_KEY()).digest();
function seal(text) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
function open(b64) {
  const b = Buffer.from(String(b64 || ''), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

// Brány. Výsledek stavu: 'paid' | 'pending' | 'cancelled'
const b64 = s => Buffer.from(s, 'utf8').toString('base64');
async function jfetch(url, opt) {
  const r = await fetch(url, opt); const t = await r.text(); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch { j = { raw: t }; }
  return { ok: r.ok, status: r.status, j };
}
function gopay(g) {
  const base = (env.GOPAY_BASE || (g.test ? 'https://gw.sandbox.gopay.com/api' : 'https://gate.gopay.cz/api')).replace(/\/$/, '');
  const secret = open(g.secret_enc);
  async function token() {
    const r = await jfetch(base + '/oauth2/token', { method: 'POST', headers: { Authorization: 'Basic ' + b64(g.client_id + ':' + secret), Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials&scope=payment-all' });
    if (!r.ok || !r.j.access_token) { const e = new Error('gopay auth ' + r.status); e.auth = true; throw e; }
    return r.j.access_token;
  }
  const api = async (method, path, body) => {
    const t = await token();
    const h = { Authorization: 'Bearer ' + t, Accept: 'application/json' }; if (body) h['Content-Type'] = 'application/json';
    return jfetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  };
  return {
    async verify() {
      try { const r = await api('GET', '/eshops/eshop/' + encodeURIComponent(g.account_id) + '/payment-instruments/CZK'); if (!r.ok) console.error('gopay verify', r.status, JSON.stringify(r.j).slice(0, 500)); return r.ok ? { ok: true } : { ok: false, why: 'GOID' }; }
      catch (e) { if (e.auth) return { ok: false, why: 'AUTH' }; throw e; }
    },
    async create(o) {
      const r = await api('POST', '/payments/payment', {
        target: { type: 'ACCOUNT', goid: Number(g.account_id) }, amount: o.amount * 100, currency: 'CZK',
        order_number: o.id, order_description: o.title.slice(0, 256), lang: 'CS',
        payer: { contact: { email: o.email } },
        items: [{ type: 'ITEM', name: o.title.slice(0, 256), amount: o.amount * 100, count: 1 }],
        callback: { return_url: o.returnUrl, notification_url: o.notifyUrl }
      });
      if (!r.ok || !r.j.id || !r.j.gw_url) throw new Error('gopay create ' + r.status + ' ' + JSON.stringify(r.j).slice(0, 300));
      return { extId: String(r.j.id), url: r.j.gw_url };
    },
    async status(id) {
      const r = await api('GET', '/payments/payment/' + encodeURIComponent(id));
      if (!r.ok) throw new Error('gopay status ' + r.status);
      const s = r.j.state; return s === 'PAID' ? 'paid' : (s === 'CANCELED' || s === 'TIMEOUTED') ? 'cancelled' : 'pending';
    }
  };
}
function comgate(g) {
  const base = (env.COMGATE_BASE || 'https://payments.comgate.cz').replace(/\/$/, '');
  const auth = () => 'Basic ' + b64(g.account_id + ':' + open(g.secret_enc));
  const call = (method, path, body) => { const h = { Authorization: auth(), Accept: 'application/json' }; if (body) h['Content-Type'] = 'application/json'; return jfetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }); };
  return {
    async verify() {
      // Dotaz na neexistující platbu: špatné údaje vrátí chybu přístupu, správné jen "nenalezeno".
      const r = await call('GET', '/v2.0/payment/transId/AAAA-BBBB-CCCC.json');
      const msg = String(r.j.message || r.j.raw || '');
      if (r.status === 401 || r.status === 403 || /access|denied|unauthori|forbidden|invalid (merchant|secret)|neplatn|přístup/i.test(msg)) return { ok: false, why: 'AUTH' };
      return { ok: true };
    },
    async create(o) {
      const r = await call('POST', '/v2.0/payment.json', {
        test: !!g.test, price: o.amount * 100, curr: 'CZK', label: 'Poukázka', refId: o.id, method: 'ALL',
        email: o.email, fullName: o.name, country: 'CZ',
        url_paid: o.returnUrl, url_cancelled: o.returnUrl, url_pending: o.returnUrl
      });
      if (!r.ok || String(r.j.code) !== '0' || !r.j.transId || !r.j.redirect) throw new Error('comgate create ' + r.status + ' ' + JSON.stringify(r.j).slice(0, 300));
      return { extId: String(r.j.transId), url: r.j.redirect };
    },
    async status(id) {
      const r = await call('GET', '/v2.0/payment/transId/' + encodeURIComponent(id) + '.json');
      if (!r.ok || (r.j.code !== undefined && String(r.j.code) !== '0')) throw new Error('comgate status ' + r.status);
      const s = r.j.status; return s === 'PAID' ? 'paid' : s === 'CANCELLED' ? 'cancelled' : 'pending';
    }
  };
}
const gateway = g => g.provider === 'gopay' ? gopay(g) : comgate(g);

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
async function fulfill(order, salon) {
  const ref = order.provider + ':' + order.ext_id, m = order.meta || {};
  const find = async () => { const x = await db('vouchers?select=token,code&pay_ref=eq.' + encodeURIComponent(ref)); return x && x[0]; };
  let v = await find();
  if (!v) {
    const months = Math.min(36, Math.max(1, +m.valid_months || 12));
    const d = new Date(); d.setMonth(d.getMonth() + months);
    const row = { salon_id: salon.id, kind: m.kind === 'service' ? 'service' : 'amount', title: m.title || 'Dárková poukázka',
      amount: Math.round(+order.amount || 0), buyer_name: m.buyer_name || '', buyer_email: m.buyer_email || '',
      recipient: m.recipient || '', message: m.message || '', pay_ref: ref, valid_until: d.toISOString().slice(0, 10) };
    for (let i = 0; i < 5 && !v; i++) {
      try {
        const r = await db('vouchers?on_conflict=pay_ref&select=token,code', { method: 'POST', body: { ...row, code: code(prefixOf(salon.name)) }, prefer: 'resolution=ignore-duplicates,return=representation' });
        v = (r && r[0]) || await find();
      } catch (e) { if (e.status !== 409) throw e; }
    }
    if (!v) throw new Error('code collision');
  }
  await db('pay_orders?id=eq.' + order.id, { method: 'PATCH', body: { status: 'paid', voucher_token: v.token } });
  return v;
}
// Zjistí stav platby u brány a případně vystaví poukázku. Vrací { state, token? }
async function settle(order) {
  if (order.status === 'paid' && order.voucher_token) return { state: 'paid', token: order.voucher_token };
  if (!order.ext_id) return { state: 'pending' };
  const [g] = await db('salon_gateway?select=*&salon_id=eq.' + order.salon_id); if (!g || g.provider !== order.provider) return { state: 'pending' };
  const st = await gateway(g).status(order.ext_id);
  if (st === 'paid') {
    const [salon] = await db('salons?select=id,name&id=eq.' + order.salon_id);
    const v = await fulfill(order, salon); return { state: 'paid', token: v.token };
  }
  if (st === 'cancelled' && order.status !== 'cancelled') await db('pay_orders?id=eq.' + order.id, { method: 'PATCH', body: { status: 'cancelled' } });
  return { state: st };
}

module.exports = { configured, send, readRaw, readBody, db, userFromReq, origin, seal, open, gateway, fulfill, settle, prefixOf, env };
