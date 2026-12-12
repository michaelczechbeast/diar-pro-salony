// Klient kupuje poukázku: připraví platbu u brány firmy (GoPay nebo Comgate).
const L = require('./_lib');
const clip = (v, n) => String(v || '').trim().slice(0, n);
module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 405, { error: 'method' });
  if (!L.configured()) return L.send(res, 503, { error: 'NOT_CONFIGURED' });
  try {
    const b = await L.readBody(req);
    const slug = clip(b.slug, 41).toLowerCase(); if (!/^[a-z0-9][a-z0-9-]{2,40}$/.test(slug)) return L.send(res, 400, { error: 'SALON' });
    const [salon] = await L.db('salons?select=id,name,slug,settings&active=is.true&slug=eq.' + slug); if (!salon) return L.send(res, 404, { error: 'SALON' });
    const vs = (salon.settings && salon.settings.vouchers) || {};
    if (!vs.on) return L.send(res, 400, { error: 'OFF' });
    const [g] = await L.db('salon_gateway?select=*&salon_id=eq.' + salon.id);
    if (!g || !g.ok) return L.send(res, 400, { error: 'NO_PAY' });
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
    const meta = { kind, title, buyer_name: name, buyer_email: email, recipient: clip(b.recipient, 80), message: clip(b.message, 200), valid_months: String(+vs.months || 12) };
    const [order] = await L.db('pay_orders?select=id', { method: 'POST', body: { salon_id: salon.id, provider: g.provider, amount, meta }, prefer: 'return=representation' });
    const o = L.origin(req);
    const p = await L.gateway(g).create({ id: order.id, amount, title: title + ' – ' + salon.name, email, name,
      returnUrl: o + '/poukazka?o=' + order.id, notifyUrl: o + '/api/pay-notify?p=' + g.provider });
    await L.db('pay_orders?id=eq.' + order.id, { method: 'PATCH', body: { ext_id: p.extId } });
    L.send(res, 200, { url: p.url });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'FAILED' }); }
};
