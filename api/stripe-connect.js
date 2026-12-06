// Salon si připojí vlastní Stripe účet (platby kartou jdou přímo jemu).
const L = require('./_lib');
module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 405, { error: 'method' });
  if (!L.configured()) return L.send(res, 503, { error: 'NOT_CONFIGURED' });
  try {
    const u = await L.userFromReq(req); if (!u || !u.id) return L.send(res, 401, { error: 'AUTH' });
    const [salon] = await L.db('salons?select=id,name&owner=eq.' + u.id); if (!salon) return L.send(res, 404, { error: 'SALON' });
    const [pay] = await L.db('salon_pay?select=stripe_account&salon_id=eq.' + salon.id);
    let acct = pay && pay.stripe_account;
    if (!acct) {
      const a = await L.stripe('POST', '/v1/accounts', { type: 'standard', country: 'CZ', email: u.email, business_profile: { name: salon.name }, metadata: { salon_id: salon.id } });
      acct = a.id;
      await L.db('salon_pay?on_conflict=salon_id', { method: 'POST', body: { salon_id: salon.id, stripe_account: acct, charges_enabled: false, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates' });
    }
    const o = L.origin(req);
    const link = await L.stripe('POST', '/v1/account_links', { account: acct, type: 'account_onboarding', refresh_url: o + '/?stripe=refresh', return_url: o + '/?stripe=return' });
    L.send(res, 200, { url: link.url });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'FAILED' }); }
};
