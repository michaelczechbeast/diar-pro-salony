// Test serverových funkcí plateb: falešná databáze (PostgREST) + falešné GoPay a Comgate.
process.env.SUPABASE_URL='https://db.test';process.env.SUPABASE_SERVICE_ROLE_KEY='svc';process.env.PAY_ENC_KEY='test-key-1234567890';
process.env.GOPAY_BASE='https://gopay.test/api';process.env.COMGATE_BASE='https://comgate.test';process.env.APP_URL='https://app.test';
const assert=require('assert'),crypto=require('crypto');
const T={salons:[{id:'s1',name:'Elegant',slug:'elegant',owner:'u1',active:true,settings:{vouchers:{on:true,services:true,amounts:[500,1000],custom:true,months:12}}}],
  records:[{id:'11111111-1111-1111-1111-111111111111',salon_id:'s1',kind:'service',data:{name:'Kosmetika',price:900}}],salon_gateway:[],pay_orders:[],vouchers:[]};
const GP={pays:{},n:0},CG={pays:{},n:0};
function filt(rows,q){for(const [k,v] of q){if(['select','order','limit','on_conflict'].includes(k))continue;
  const [op,...r]=v.split('.');const val=r.join('.');
  rows=rows.filter(x=>op==='eq'?String(x[k])===val:op==='is'?String(x[k])===val:op==='not'?(val==='is.null'?x[k]!=null:true):op==='gte'?String(x[k])>=val:true)}
  if(q.get('limit'))rows=rows.slice(0,+q.get('limit'));return rows}
const res=(status,body,text)=>({ok:status<300,status,text:async()=>text!==undefined?text:JSON.stringify(body),json:async()=>body});
global.fetch=async(url,o={})=>{
  if((o.method||'GET')==='GET'&&o.headers&&o.headers['Content-Type']&&!url.includes('db.test'))return res(500,{errors:[{description:'Cannot consume content type'}]});
  const u=new URL(url),m=o.method||'GET',body=o.body?(o.headers&&/json/.test(o.headers['Content-Type']||'')?JSON.parse(o.body):o.body):null;
  if(u.host==='db.test'){
    if(u.pathname==='/auth/v1/user')return o.headers.Authorization==='Bearer good'?res(200,{id:'u1'}):res(401,{});
    const t=u.pathname.split('/').pop(),q=u.searchParams;let rows=T[t];
    if(m==='GET')return res(200,filt(rows,q));
    if(m==='POST'){const oc=q.get('on_conflict');let r={...body};if(t==='pay_orders'){r.id=crypto.randomUUID();r.status='new';r.created_at=new Date().toISOString();r.ext_id=null}
      if(t==='vouchers'){r.token=r.token||crypto.randomUUID();r.status='paid'}
      const ex=oc&&rows.find(x=>x[oc]===r[oc]);
      if(ex){if(/merge/.test(o.headers.Prefer||''))Object.assign(ex,r);return res(201,[])}
      rows.push(r);return res(201,[r])}
    if(m==='PATCH'){filt(rows,q).forEach(x=>Object.assign(x,body));return res(204,null,'')}
    if(m==='DELETE'){const del=filt(rows,q);T[t]=rows.filter(x=>!del.includes(x));return res(204,null,'')}
  }
  if(u.host==='gopay.test'){
    const p=u.pathname.replace('/api','');
    if(p==='/oauth2/token')return o.headers.Authorization==='Basic '+Buffer.from('cid:csecret').toString('base64')?res(200,{access_token:'tok'}):res(403,{errors:[]});
    if(o.headers.Authorization!=='Bearer tok')return res(403,{});
    if(p.startsWith('/eshops/eshop/'))return p.includes('8123456789')?res(200,{enabledPaymentInstruments:[]}):res(403,{errors:[{error_name:'INVALID'}]});
    if(p==='/payments/payment'&&m==='POST'){const id=String(3000000000+(++GP.n));GP.pays[id]={...body,state:'CREATED'};return res(200,{id:+id,gw_url:'https://gopay.test/gw/'+id,state:'CREATED'})}
    const mm=p.match(/^\/payments\/payment\/(\d+)$/);if(mm)return GP.pays[mm[1]]?res(200,{id:+mm[1],state:GP.pays[mm[1]].state}):res(404,{});
  }
  if(u.host==='comgate.test'){
    if(o.headers.Authorization!=='Basic '+Buffer.from('m123:heslo').toString('base64'))return res(401,{code:1401,message:'Access denied'});
    if(u.pathname==='/v2.0/payment.json'){const id='CG'+(++CG.n)+'-AAAA-BBBB';CG.pays[id]={...body,status:'PENDING'};return res(200,{code:0,message:'OK',transId:id,redirect:'https://comgate.test/pay/'+id})}
    const mm=u.pathname.match(/^\/v2.0\/payment\/transId\/(.+)\.json$/);
    if(mm)return CG.pays[mm[1]]?res(200,{code:0,status:CG.pays[mm[1]].status,transId:mm[1]}):res(200,{code:1400,message:'Payment not found'});
  }
  throw new Error('unexpected fetch '+m+' '+url);
};
const call=async(file,{method='GET',query={},body,auth}={})=>{const h=require(require('path').join(__dirname,'..','api',file));let out={};
  const r={headers:{},setHeader(k,v){this.headers[k]=v},status(c){out.status=c;return this},json(j){out.body=j},send(t){out.body=t}};
  await h({method,query,body,headers:{authorization:auth?'Bearer '+auth:'',host:'app.test'}},r);return out};
(async()=>{
  let r=await call('pay-setup',{auth:'bad'});assert.equal(r.status,401);
  r=await call('pay-setup',{auth:'good'});assert.equal(r.body.gateway,null);
  // GoPay: špatné heslo, špatné GoID, správně
  r=await call('pay-setup',{method:'POST',auth:'good',body:{provider:'gopay',account_id:'8123456789',client_id:'cid',secret:'zle',test:true}});assert.equal(r.body.gateway.ok,false);assert.equal(r.body.why,'AUTH');
  r=await call('pay-setup',{method:'POST',auth:'good',body:{provider:'gopay',account_id:'8000000000',client_id:'cid',secret:'csecret',test:true}});assert.equal(r.body.why,'GOID');
  r=await call('pay-setup',{method:'POST',auth:'good',body:{provider:'gopay',account_id:'8123456789',client_id:'cid',secret:'csecret',test:true}});assert.equal(r.body.gateway.ok,true);
  assert.ok(!JSON.stringify(T.salon_gateway).includes('csecret'),'heslo je šifrované');assert.ok(!JSON.stringify(r.body).includes('secret_enc'));
  // úprava bez nového hesla ponechá uložené
  r=await call('pay-setup',{method:'POST',auth:'good',body:{provider:'gopay',account_id:'8123456789',client_id:'cid',secret:'',test:true}});assert.equal(r.body.gateway.ok,true);
  // nákup poukázky
  r=await call('voucher-checkout',{method:'POST',body:{slug:'elegant',kind:'amount',amount:1000,buyer_name:'Jana Nová',buyer_email:'jana@x.cz',recipient:'Máma'}});
  assert.equal(r.status,200,JSON.stringify(r.body));assert.ok(r.body.url.startsWith('https://gopay.test/gw/'));
  const ord=T.pay_orders[0],gpId=ord.ext_id,sent=GP.pays[gpId];
  assert.equal(sent.amount,100000);assert.equal(sent.target.goid,8123456789);assert.equal(sent.callback.return_url,'https://app.test/poukazka?o='+ord.id);assert.equal(sent.callback.notification_url,'https://app.test/api/pay-notify?p=gopay');
  r=await call('voucher-confirm',{query:{o:ord.id}});assert.ok(r.body.pending);assert.equal(T.vouchers.length,0);
  GP.pays[gpId].state='PAID';
  r=await call('pay-notify',{query:{p:'gopay',id:gpId}});assert.equal(r.status,200);assert.equal(T.vouchers.length,1);
  r=await call('voucher-confirm',{query:{o:ord.id}});assert.equal(r.body.token,T.vouchers[0].token);
  r=await call('pay-notify',{query:{p:'gopay',id:gpId}});assert.equal(T.vouchers.length,1,'bez duplicit');
  const v=T.vouchers[0];assert.equal(v.amount,1000);assert.equal(v.recipient,'Máma');assert.equal(v.buyer_email,'jana@x.cz');assert.ok(/^ELEGA-/.test(v.code));
  // zrušená platba
  r=await call('voucher-checkout',{method:'POST',body:{slug:'elegant',kind:'service',service_id:'11111111-1111-1111-1111-111111111111',buyer_name:'Petr',buyer_email:'p@x.cz'}});
  const o2=T.pay_orders[1];assert.equal(GP.pays[o2.ext_id].amount,90000);GP.pays[o2.ext_id].state='CANCELED';
  r=await call('voucher-confirm',{query:{o:o2.id}});assert.ok(r.body.cancelled);assert.equal(r.body.slug,'elegant');
  // nedokončená platba se dohledá při otevření Poukázek
  r=await call('voucher-checkout',{method:'POST',body:{slug:'elegant',kind:'amount',amount:500,buyer_name:'Eva',buyer_email:'e@x.cz'}});
  const o3=T.pay_orders[2];GP.pays[o3.ext_id].state='PAID';
  r=await call('pay-setup',{auth:'good'});assert.equal(r.body.fixed,1);assert.equal(T.vouchers.length,2);
  // nepovolená částka
  r=await call('voucher-checkout',{method:'POST',body:{slug:'elegant',kind:'amount',amount:30,buyer_name:'Eva',buyer_email:'e@x.cz'}});assert.equal(r.body.error,'AMOUNT');
  // Comgate
  r=await call('pay-setup',{method:'POST',auth:'good',body:{provider:'comgate',account_id:'m123',secret:'spatne'}});assert.equal(r.body.gateway.ok,false);
  r=await call('voucher-checkout',{method:'POST',body:{slug:'elegant',kind:'amount',amount:500,buyer_name:'Eva',buyer_email:'e@x.cz'}});assert.equal(r.body.error,'NO_PAY');
  r=await call('pay-setup',{method:'POST',auth:'good',body:{provider:'comgate',account_id:'m123',secret:'heslo',test:true}});assert.equal(r.body.gateway.ok,true,JSON.stringify(r.body));
  r=await call('voucher-checkout',{method:'POST',body:{slug:'elegant',kind:'amount',amount:2500,buyer_name:'Ota Malý',buyer_email:'o@x.cz'}});
  assert.equal(r.status,200,JSON.stringify(r.body));const o4=T.pay_orders[3],cp=CG.pays[o4.ext_id];
  assert.equal(cp.price,250000);assert.equal(cp.test,true);assert.equal(cp.refId,o4.id);assert.equal(cp.fullName,'Ota Malý');assert.ok(cp.label.length<=16);
  CG.pays[o4.ext_id].status='PAID';
  r=await call('pay-notify',{method:'POST',query:{p:'comgate'},body:{transId:o4.ext_id,status:'PAID'}});assert.equal(r.body,'code=0&message=OK');assert.equal(T.vouchers.length,3);
  // podvržená notifikace (u brány nezaplaceno) nic nevystaví
  r=await call('voucher-checkout',{method:'POST',body:{slug:'elegant',kind:'amount',amount:500,buyer_name:'X Y',buyer_email:'x@x.cz'}});
  const o5=T.pay_orders[4];r=await call('pay-notify',{method:'POST',query:{p:'comgate'},body:{transId:o5.ext_id,status:'PAID'}});assert.equal(T.vouchers.length,3);
  // odpojení
  r=await call('pay-setup',{method:'DELETE',auth:'good'});assert.equal(T.salon_gateway.length,0);
  console.log('API testy OK');
})().catch(e=>{console.error(e);process.exit(1)});
