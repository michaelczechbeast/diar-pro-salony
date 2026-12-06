// Klient kupuje poukázku: připraví platbu kartou na Stripe účtu salonu.
const L = require('./_lib');
const clip = (v, n) => String(v || '').trim().slice(0, n);
module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 405, { error: 'method' });
  if (!L.configured()) return L.send(res, 503, { error: 'NOT_CONFIGURED' });
  try {
    const b = await L.readJson(req);
    const slug = clip(b.slug, 41).toLowerCase(); if (!/^[a-z0-9][a-z0-9-]{2,40}$/.test(slug)) return L.send(res, 400, { error: 'SALON' });
    const [salon] = await L.db('salons?select=id,name,slug,settings&active=is.true&slug=eq.' + slug); if (!salon) return L.send(res, 404, { error: 'SALON' });
    const vs = (salon.settings && salon.settings.vouchers) || {};
    if (!vs.on) return L.send(res, 400, { error: 'OFF' });
    const [pay] = await L.db('salon_pay?select=stripe_account,charges_enabled&salon_id=eq.' + salon.id);
    if (!pay || !pay.charges_enabled) return L.send(res, 400, { error: 'NO_PAY' });
    const name = clip(b.buyer_name, 80), email = clip(b.buyer_email, 120);
    if (name.length < 2) return L.send(res, 400, { error: 'BAD_NAME' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return L.send(res, 400, { error: 'BAD_EMAIL' });
    let kind, title, amount;
    if (b.kind === 'service') {
      if (!vs.services) return L.send(res, 400, { error: 'OFF' });
      if (!/^[0-9a-f-]{36}$/i.test(String(b.service_id || ''))) return L.send(res, 400, { error: 'SERVICE' });
      const [svc] = await L.db('records?select=data&kind=eq.service&salon_id=eq.' + salon.id + '&id=eq.' + b.service_id);
      if (!svc) return L.send(res, 400, { error: 'SERVICE' });
      kind = 'service'; amount = Math.round(+svc.data.price || 0); title = 'Poukázka: ' + clip(svc.data.name, 80);
    } else {
      amount = Math.round(+b.amount || 0);
      const allowed = (vs.amounts || []).map(Number);
      if (!allowed.includes(amount) && !(vs.custom && amount >= 200 && amount <= 20000)) return L.send(res, 400, { error: 'AMOUNT' });
      kind = 'amount'; title = 'Dárková poukázka ' + new Intl.NumberFormat('cs-CZ').format(amount) + ' Kč';
    }
    if (!(amount >= 50 && amount <= 50000)) return L.send(res, 400, { error: 'AMOUNT' });
    const o = L.origin(req);
    const s = await L.stripe('POST', '/v1/checkout/sessions', {
      mode: 'payment', locale: 'cs', customer_email: email,
      line_items: { 0: { quantity: 1, price_data: { currency: 'czk', unit_amount: amount * 100, product_data: { name: title, description: salon.name } } } },
      success_url: o + '/poukazka?s=' + salon.slug + '&session_id={CHECKOUT_SESSION_ID}',
      cancel_url: o + '/s/' + salon.slug + '?poukazka=zruseno',
      payment_intent_data: { description: title + ' – ' + salon.name },
      metadata: { salon_id: salon.id, kind, title, buyer_name: name, recipient: clip(b.recipient, 80), message: clip(b.message, 200), valid_months: String(+vs.months || 12) }
    }, pay.stripe_account);
    L.send(res, 200, { url: s.url });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'FAILED' }); }
};
