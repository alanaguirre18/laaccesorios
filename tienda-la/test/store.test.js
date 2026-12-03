import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import store from '../api/store.js';
import webhook from '../api/webhook.js';

const buyer='11111111-2222-4333-8444-555555555555';
const item='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const order='aaaaaaaa-bbbb-4ccc-8ddd-dddddddddddd';
Object.assign(process.env,{
  APP_URL:'https://tienda.example',
  SUPABASE_URL:'https://db.example',
  SUPABASE_ANON_KEY:'anon-key',
  SUPABASE_SERVICE_ROLE_KEY:'server-key',
  MP_ACCESS_TOKEN:'example-token',
  MP_WEBHOOK_SECRET:'webhook-test-secret'
});

function json(data) {return new Response(JSON.stringify(data));}
function authenticate(url) {
  if (url.endsWith('/auth/v1/user')) return json({id:buyer,email:'cliente@example.com'});
  if (url.includes('/rest/v1/admins?')) return json([]);
}

async function request(action,{method='GET',headers={},body,route=store,url}={}) {
  const result={code:200,headers:{}};
  await route({
    url:url || '/api/store?action='+action,method,body,
    headers:{origin:process.env.APP_URL,'content-type':'application/json',cookie:'la_session=token',...headers}
  },{
    setHeader(name,value){result.headers[name]=value;},
    status(code){result.code=code;return this;},
    json(data){result.data=data;}
  });
  return result;
}

test('a customer cannot access inventory or type in a different buyer ID',async t=>{
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const account=authenticate(url);
    if(account) return account;
    assert.match(url,new RegExp('user_id=eq\\.'+buyer));
    assert.equal(options.headers.apikey,'server-key');
    return json([]);
  });
  assert.equal((await request('admin')).code,403);
  assert.equal((await request('product',{method:'POST',body:{}})).code,403);
  assert.deepEqual((await request('orders&user_id=eq.someone-else')).data,[]);
});

test('checkout uses the database snapshot for the amount and buyer',async t=>{
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const account=authenticate(url);
    if(account) return account;
    if(url.endsWith('/reserve_order')) {
      const data=JSON.parse(options.body);
      assert.deepEqual(data,{buyer,buyer_email:'cliente@example.com',cart:[{id:item,quantity:2,price:1}]});
      return json([{id:order,expires_at:'2026-12-03T23:00:00Z',items:[{id:item,quantity:2,price:18500,name:'Funda',model:'iPhone 15'}]}]);
    }
    if(url.includes('api.mercadopago.com')) {
      const data=JSON.parse(options.body);
      assert.equal(data.items[0].unit_price,18500);
      assert.equal(data.external_reference,order);
      return json({id:'preference',init_point:'https://www.mercadopago.com.ar/checkout'});
    }
    assert.match(url,/orders\?id=eq\./);
    return new Response(null,{status:204});
  });
  const response=await request('checkout',{method:'POST',body:{cart:[{id:item,quantity:2,price:1}],buyer:'other'}});
  assert.equal(response.code,200);
  assert.match(response.data.url,/mercadopago/);
});

test('cross-origin mutations are rejected',async t=>{
  t.mock.method(globalThis,'fetch',()=>assert.fail('No upstream request expected'));
  assert.equal((await request('checkout',{method:'POST',headers:{origin:'https://other.example'},body:{}})).code,403);
});

test('only signed payment notifications trigger an authoritative payment lookup',async t=>{
  let paymentChecked=false;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(url.endsWith('/v1/payments/123')) {
      paymentChecked=true;
      return json({status:'approved',external_reference:order,transaction_amount:37000,currency_id:'ARS'});
    }
    assert.ok(paymentChecked);
    assert.match(url,/apply_payment$/);
    assert.deepEqual(JSON.parse(options.body),{order_ref:order,mp_id:'123',mp_status:'approved',mp_amount:37000,mp_currency:'ARS'});
    return new Response(null,{status:204});
  });
  const args={method:'POST',url:'/api/webhook?data.id=123',route:webhook,body:{type:'payment',status:'fraudulent-payload'}};
  assert.equal((await request('',args)).code,401);
  assert.equal(paymentChecked,false);
  const ts='1800000000';
  const sig=createHmac('sha256',process.env.MP_WEBHOOK_SECRET).update('id:123;request-id:webhook-1;ts:'+ts+';').digest('hex');
  const result=await request('',{...args,headers:{'x-signature':'ts='+ts+',v1='+sig,'x-request-id':'webhook-1'}});
  assert.equal(result.code,200);
  assert.equal(paymentChecked,true);
});
