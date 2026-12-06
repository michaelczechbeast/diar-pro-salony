// Po návratu z platby: ověří u Stripe, že je zaplaceno, a vystaví poukázku.
const L = require('./_lib');
module.exports = async (req, res) => {
  if (!L.configured()) return L.send(res, 503, { error: 'NOT_CONFIGURED' });
  try {
    const q = req.query || {}; const sid = String(q.session_id || ''), slug = String(q.s || '').toLowerCase();
    if (!/^cs_[A-Za-z0-9_]+$/.test(sid) || !/^[a-z0-9-]{3,41}$/.test(slug)) return L.send(res, 400, { error: 'BAD' });
    const [salon] = await L.db('salons?select=id,name&slug=eq.' + slug); if (!salon) return L.send(res, 404, { error: 'SALON' });
    const [pay] = await L.db('salon_pay?select=stripe_account&salon_id=eq.' + salon.id); if (!pay || !pay.stripe_account) return L.send(res, 404, { error: 'NO_PAY' });
    const s = await L.stripe('GET', '/v1/checkout/sessions/' + encodeURIComponent(sid), null, pay.stripe_account);
    if (s.payment_status !== 'paid') return L.send(res, 200, { pending: true });
    const v = await L.fulfill(s, salon);
    L.send(res, 200, { token: v.token });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'FAILED' }); }
};
