// Brána sem dá vědět o změně platby (i když kupující zavře prohlížeč dřív, než se vrátí).
// Zprávě samotné nevěříme: stav si vždy ověříme přímo u brány.
const L = require('./_lib');
module.exports = async (req, res) => {
  const p = String((req.query || {}).p || '');
  const ok = () => { res.setHeader('Cache-Control', 'no-store'); if (p === 'comgate') { res.setHeader('Content-Type', 'text/plain'); res.status(200).send('code=0&message=OK'); } else res.status(200).json({ ok: true }); };
  if (!L.configured() || !['gopay', 'comgate'].includes(p)) return L.send(res, 400, { error: 'BAD' });
  try {
    const b = req.method === 'POST' ? await L.readBody(req) : {};
    const ext = String(p === 'gopay' ? (req.query.id || '') : (b.transId || req.query.transId || '')).slice(0, 64);
    if (!ext) return L.send(res, 400, { error: 'BAD' });
    const [order] = await L.db('pay_orders?select=*&provider=eq.' + p + '&ext_id=eq.' + encodeURIComponent(ext));
    if (order) await L.settle(order);
    ok();
  } catch (e) { console.error(e); L.send(res, 500, { error: 'FAILED' }); }
};
