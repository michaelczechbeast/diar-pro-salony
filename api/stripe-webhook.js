// Stripe sem dá vědět o zaplacení, i když kupující zavře prohlížeč dřív, než se vrátí.
const L = require('./_lib');
module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 405, { error: 'method' });
  const raw = await L.readRaw(req);
  if (!L.verifySig(raw, req.headers['stripe-signature'], L.env.STRIPE_WEBHOOK_SECRET)) return L.send(res, 400, { error: 'SIG' });
  let ev; try { ev = JSON.parse(raw); } catch { return L.send(res, 400, { error: 'JSON' }); }
  try {
    if (ev.type === 'checkout.session.completed' || ev.type === 'checkout.session.async_payment_succeeded') {
      const s = ev.data.object, acct = ev.account;
      if (acct) {
        const [pay] = await L.db('salon_pay?select=salon_id&stripe_account=eq.' + encodeURIComponent(acct));
        if (pay) { const [salon] = await L.db('salons?select=id,name&id=eq.' + pay.salon_id); if (salon) await L.fulfill(s, salon); }
      }
    }
    if (ev.type === 'account.updated' && ev.account) {
      const a = ev.data.object;
      await L.db('salon_pay?stripe_account=eq.' + encodeURIComponent(ev.account), { method: 'PATCH', body: { charges_enabled: !!a.charges_enabled, updated_at: new Date().toISOString() } });
    }
    L.send(res, 200, { received: true });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'FAILED' }); }
};
// Stripe potřebuje původní text zprávy kvůli podpisu
module.exports.config = { api: { bodyParser: false } };
