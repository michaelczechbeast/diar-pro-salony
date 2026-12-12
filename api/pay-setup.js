// Nastavení platební brány firmy. GET = stav (bez hesla) + dohledání nedokončených plateb, POST = uložit a ověřit, DELETE = odpojit.
const L = require('./_lib');
const clip = (v, n) => String(v || '').trim().slice(0, n);
const pub = g => g ? { provider: g.provider, account_id: g.account_id, client_id: g.client_id, test: g.test, ok: g.ok } : null;
module.exports = async (req, res) => {
  if (!L.configured()) return L.send(res, 200, { configured: false });
  try {
    const u = await L.userFromReq(req); if (!u || !u.id) return L.send(res, 401, { error: 'AUTH' });
    const [salon] = await L.db('salons?select=id&owner=eq.' + u.id); if (!salon) return L.send(res, 404, { error: 'SALON' });
    const [cur] = await L.db('salon_gateway?select=*&salon_id=eq.' + salon.id);
    if (req.method === 'GET') {
      let fixed = 0;
      if (cur) {
        const since = new Date(Date.now() - 3 * 864e5).toISOString();
        const open = await L.db('pay_orders?select=*&status=eq.new&ext_id=not.is.null&salon_id=eq.' + salon.id + '&created_at=gte.' + since + '&order=created_at.desc&limit=15');
        for (const o of open || []) { try { if ((await L.settle(o)).state === 'paid') fixed++; } catch (e) { console.error(e); } }
      }
      return L.send(res, 200, { configured: true, gateway: pub(cur), fixed });
    }
    if (req.method === 'DELETE') { await L.db('salon_gateway?salon_id=eq.' + salon.id, { method: 'DELETE' }); return L.send(res, 200, { configured: true, gateway: null }); }
    if (req.method !== 'POST') return L.send(res, 405, { error: 'method' });
    const b = await L.readBody(req);
    const provider = b.provider === 'gopay' ? 'gopay' : b.provider === 'comgate' ? 'comgate' : '';
    if (!provider) return L.send(res, 400, { error: 'PROVIDER' });
    const account_id = clip(b.account_id, 40).replace(/\s/g, ''), client_id = provider === 'gopay' ? clip(b.client_id, 80).replace(/\s/g, '') : '';
    let secret = clip(b.secret, 200);
    if (!account_id || (provider === 'gopay' && (!/^\d{6,12}$/.test(account_id) || !client_id))) return L.send(res, 400, { error: 'FIELDS' });
    let secret_enc;
    if (secret) secret_enc = L.seal(secret);
    else if (cur && cur.provider === provider) secret_enc = cur.secret_enc;
    else return L.send(res, 400, { error: 'FIELDS' });
    const g = { salon_id: salon.id, provider, account_id, client_id, secret_enc, test: !!b.test };
    const v = await L.gateway(g).verify();
    g.ok = !!v.ok; g.updated_at = new Date().toISOString();
    await L.db('salon_gateway?on_conflict=salon_id', { method: 'POST', body: g, prefer: 'resolution=merge-duplicates,return=minimal' });
    L.send(res, 200, { configured: true, gateway: pub(g), why: v.ok ? undefined : v.why });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'FAILED' }); }
};
