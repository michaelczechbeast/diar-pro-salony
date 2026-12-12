// Po návratu z platební brány: ověří stav platby a vystaví poukázku.
const L = require('./_lib');
module.exports = async (req, res) => {
  if (!L.configured()) return L.send(res, 503, { error: 'NOT_CONFIGURED' });
  try {
    const oid = String((req.query || {}).o || '');
    if (!/^[0-9a-f-]{36}$/i.test(oid)) return L.send(res, 400, { error: 'BAD' });
    const [order] = await L.db('pay_orders?select=*&id=eq.' + oid); if (!order) return L.send(res, 404, { error: 'ORDER' });
    const r = await L.settle(order);
    if (r.state === 'paid') return L.send(res, 200, { token: r.token });
    const [s] = await L.db('salons?select=slug,name&id=eq.' + order.salon_id);
    L.send(res, 200, { [r.state]: true, slug: s && s.slug, name: s && s.name });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'FAILED' }); }
};
