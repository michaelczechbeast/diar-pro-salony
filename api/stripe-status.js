// Zjistí, jestli má salon platby kartou aktivní, a uloží to.
const L = require('./_lib');
module.exports = async (req, res) => {
  if (!L.configured()) return L.send(res, 200, { configured: false });
  try {
    const u = await L.userFromReq(req); if (!u || !u.id) return L.send(res, 401, { error: 'AUTH' });
    const [salon] = await L.db('salons?select=id&owner=eq.' + u.id); if (!salon) return L.send(res, 404, { error: 'SALON' });
    const [pay] = await L.db('salon_pay?select=stripe_account,charges_enabled&salon_id=eq.' + salon.id);
    if (!pay || !pay.stripe_account) return L.send(res, 200, { configured: true, connected: false });
    const a = await L.stripe('GET', '/v1/accounts/' + encodeURIComponent(pay.stripe_account));
    const en = !!a.charges_enabled;
    if (en !== pay.charges_enabled) await L.db('salon_pay?salon_id=eq.' + salon.id, { method: 'PATCH', body: { charges_enabled: en, updated_at: new Date().toISOString() } });
    L.send(res, 200, { configured: true, connected: true, charges_enabled: en, details_submitted: !!a.details_submitted });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'FAILED' }); }
};
