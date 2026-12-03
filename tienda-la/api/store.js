import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const config = process.env;
const fail = (status, message) => { throw new RequestError(status, message); };
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const projectReady = () => config.SUPABASE_URL && config.SUPABASE_ANON_KEY && config.SUPABASE_SERVICE_ROLE_KEY;
const paymentReady = () => config.MP_ACCESS_TOKEN && config.MP_WEBHOOK_SECRET && config.APP_URL?.startsWith('https://');

async function upstream(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  const data = await response.json().catch(() => null);
  return { response, data };
}

async function database(path, method = 'GET', body, returnRows = false) {
  const key = config.SUPABASE_SERVICE_ROLE_KEY;
  const headers = { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  if (returnRows) headers.Prefer = 'return=representation';
  const {response,data} = await upstream(config.SUPABASE_URL + '/rest/v1/' + path,
    {method,headers,body:body === undefined ? undefined : JSON.stringify(body)});
  if (!response.ok) {
    if (data?.code === 'P0001') fail(409, data.message);
    fail(502, 'No pudimos guardar o consultar los datos. Probá de nuevo.');
  }
  return data;
}

function auth(path, method = 'GET', body, token) {
  const key = config.SUPABASE_ANON_KEY;
  return upstream(config.SUPABASE_URL + '/auth/v1/' + path, {
    method, headers: {apikey:key, 'Content-Type':'application/json', ...(token && {Authorization:'Bearer '+token})},
    body:body === undefined ? undefined : JSON.stringify(body)
  });
}

const cookie = (token, age) => 'la_session=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age
  + (config.APP_URL?.startsWith('http://localhost:') ? '' : '; Secure');

async function session(req) {
  const token = req.headers.cookie?.match(/(?:^|; )la_session=([\w.-]+)/)?.[1];
  if (!token) return null;
  const {response,data} = await auth('user','GET',undefined,token);
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) fail(502,'No pudimos verificar la sesión.');
  const admin = await database('admins?select=user_id&user_id=eq.' + data.id);
  return {user:data, admin:admin.length > 0, token};
}

async function mercado(path, method = 'GET', body) {
  const {response,data} = await upstream('https://api.mercadopago.com/' + path, {
    method, headers:{Authorization:'Bearer ' + config.MP_ACCESS_TOKEN,'Content-Type':'application/json'},
    body:body === undefined ? undefined : JSON.stringify(body)
  });
  if (!response.ok || !data) fail(502,'Mercado Pago no respondió correctamente. Probá de nuevo.');
  return data;
}

function checkSignature(req, id) {
  const parts = Object.fromEntries(String(req.headers['x-signature'] || '').split(',').map(item => item.trim().split('=')));
  const requestId = req.headers['x-request-id'];
  if (!requestId || !/^\d{10,13}$/.test(parts.ts || '') || !/^[a-f\d]{64}$/i.test(parts.v1 || '')) return false;
  const manifest = 'id:' + id.toLowerCase() + ';request-id:' + requestId + ';ts:' + parts.ts + ';';
  const expected = createHmac('sha256',config.MP_WEBHOOK_SECRET).update(manifest).digest();
  return timingSafeEqual(expected,Buffer.from(parts.v1,'hex'));
}

function imageType(bytes) {
  if (bytes.subarray(0,3).equals(Buffer.from([255,216,255]))) return ['jpeg','jpg'];
  if (bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return ['png','png'];
  if (bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP') return ['webp','webp'];
  fail(400,'Elegí una imagen JPEG, PNG o WebP.');
}

async function uploadImage(photo) {
  if (typeof photo !== 'string' || photo.length > 2796204) fail(400,'La imagen debe pesar hasta 2 MB.');
  const bytes = Buffer.from(photo,'base64');
  if (bytes.length > 2097152) fail(400,'La imagen debe pesar hasta 2 MB.');
  const [type,ext] = imageType(bytes);
  const path = 'catalog/' + randomUUID() + '.' + ext;
  const key = config.SUPABASE_SERVICE_ROLE_KEY;
  const {response} = await upstream(config.SUPABASE_URL + '/storage/v1/object/' + path, {
    method:'POST',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'image/'+type},body:bytes
  });
  if (!response.ok) fail(502,'No pudimos subir la imagen.');
  return config.SUPABASE_URL + '/storage/v1/object/public/' + path;
}

async function readBody(req) {
  if (req.body !== undefined) return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2900000) fail(413,'El archivo es demasiado grande.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}

export default async function handler(req,res,webhookRoute=false) {
  res.setHeader('Cache-Control','no-store');
  const send = (data,status=200) => res.status(status).json(data);
  try {
    const url = new URL(req.url,'http://localhost');
    const action = webhookRoute === true ? 'webhook' : url.searchParams.get('action');
    const get = req.method === 'GET';
    const post = req.method === 'POST';
    if (!get && !post) fail(405,'Método no permitido.');
    if (get && action === 'catalog') {
      return send({products:projectReady() ? await database('rpc/catalog_products','POST',{}) : [], ready:!!projectReady(),
        payments:!!paymentReady()});
    }
    if (!projectReady()) fail(503,'La tienda todavía está en preparación.');
    if (post && webhookRoute === true) {
      const id = url.searchParams.get('data.id');
      if (!paymentReady() || !id || !/^\d{1,30}$/.test(id) || !checkSignature(req,id)) fail(401,'Firma inválida.');
      const event = await readBody(req);
      if (event.type !== 'payment') return send({ok:true});
      const payment = await mercado('v1/payments/' + id);
      if (uuid.test(payment.external_reference || '')) {
        await database('rpc/apply_payment','POST',{
          order_ref:payment.external_reference, mp_id:id, mp_status:payment.status,
          mp_amount:payment.transaction_amount, mp_currency:payment.currency_id
        });
      }
      return send({ok:true});
    }
    if (post && req.headers.origin !== new URL(config.APP_URL).origin) fail(403,'Solicitud no permitida.');
    if (post && !req.headers['content-type']?.startsWith('application/json')) fail(415,'Formato no admitido.');
    const body = post ? await readBody(req) : {};
    if (post && ['signup','login','recover','verify'].includes(action)) {
      const email = typeof body.email === 'string' ? body.email.trim() : '';
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400,'Ingresá un correo válido.');
      if (action === 'recover') {
        const result = await auth('recover','POST',{email});
        if (result.response.status === 429) fail(429,'Esperá antes de pedir otro código.');
        return send({message:'Si la cuenta existe, vas a recibir un código por correo.'});
      }
      if (action === 'verify') {
        if (!/^\d{6,10}$/.test(body.code || '')) fail(400,'Ingresá el código del correo.');
        const result = await auth('verify','POST',{email,token:body.code,type:'recovery'});
        if (!result.response.ok) fail(400,'El código es inválido o venció.');
        res.setHeader('Set-Cookie',cookie(result.data.access_token,result.data.expires_in));
        return send({message:'Código confirmado. Ya podés cambiar tu contraseña.'});
      }
      if (typeof body.password !== 'string' || body.password.length < 10 || body.password.length > 72
          || Buffer.byteLength(body.password) > 72) fail(400,'Usá una contraseña de 10 a 72 bytes.');
      const result = await auth(action === 'signup' ? 'signup' : 'token?grant_type=password','POST',{email,password:body.password});
      if (result.response.status === 429) fail(429,'Demasiados intentos. Probá más tarde.');
      if (!result.response.ok) fail(400,action === 'login' ? 'Revisá tus datos y confirmá tu correo.' : 'No se pudo crear la cuenta.');
      if (action === 'signup') return send({message:'Revisá tu correo y confirmá el registro para ingresar.'});
      res.setHeader('Set-Cookie',cookie(result.data.access_token,result.data.expires_in));
      return send({ok:true});
    }

    const account = await session(req);
    if (get && action === 'me') return send({email:account?.user.email || '',admin:account?.admin || false});
    if (post && action === 'logout') {
      if (account) await auth('logout?scope=local','POST',undefined,account.token);
      res.setHeader('Set-Cookie',cookie('',0));
      return send({ok:true});
    }
    if (!account) fail(401,'Iniciá sesión para continuar.');
    if (post && action === 'password') {
      if (typeof body.password !== 'string' || body.password.length < 10 || Buffer.byteLength(body.password) > 72)
        fail(400,'Usá una contraseña de 10 a 72 bytes.');
      const result = await auth('user','PUT',{password:body.password},account.token);
      if (!result.response.ok) fail(400,'No se pudo cambiar la contraseña.');
      return send({message:'Contraseña actualizada.'});
    }
    if (get && action === 'orders') {
      const rows = await database('orders?select=id,items,total,status,preference_id,expires_at,created_at,fulfilled_at&user_id=eq.'
        + account.user.id + '&order=created_at.desc&limit=100');
      return send(rows.map(row => ({...row,status:row.status === 'pending' && Date.parse(row.expires_at) <= Date.now() ? 'expired' : row.status})));
    }
    if (post && ['checkout','resume'].includes(action)) {
      if (!paymentReady()) fail(503,'El medio de pago todavía está en preparación.');
      if (action === 'resume') {
        if (!uuid.test(body.id || '')) fail(400,'Pedido inválido.');
        const [order] = await database('orders?select=preference_id,expires_at,status&id=eq.'+body.id+'&user_id=eq.'+account.user.id);
        if (!order?.preference_id || order.status !== 'pending' || Date.parse(order.expires_at) <= Date.now())
          fail(409,'Este pago ya no está disponible.');
        const preference = await mercado('checkout/preferences/' + encodeURIComponent(order.preference_id));
        return send({url:preference.init_point});
      }
      if (!Array.isArray(body.cart) || body.cart.length < 1 || body.cart.length > 20 ||
          new Set(body.cart.map(line=>line?.id)).size !== body.cart.length ||
          !body.cart.every(line=>uuid.test(line?.id || '') && Number.isInteger(line.quantity) && line.quantity >= 1 && line.quantity <= 10))
        fail(400,'Revisá las cantidades del carrito.');
      const reservation = await database('rpc/reserve_order','POST',{buyer:account.user.id,buyer_email:account.user.email,cart:body.cart});
      const order = Array.isArray(reservation) ? reservation[0] : reservation;
      if (!order?.id) fail(502,'No se pudo confirmar la reserva.');
      let preference;
      try {
        const origin = new URL(config.APP_URL).origin;
        preference = await mercado('checkout/preferences','POST',{
          items:order.items.map(item=>({id:item.id,title:item.name+' · '+item.model,quantity:item.quantity,unit_price:item.price,currency_id:'ARS'})),
          external_reference:order.id,expires:true,
          expiration_date_from:new Date(Date.now()-60000).toISOString(),
          expiration_date_to:new Date(order.expires_at).toISOString(),
          back_urls:{success:origin+'/?view=cuenta&retorno=ok',pending:origin+'/?view=cuenta&retorno=ok',failure:origin+'/?view=cuenta&retorno=ok'},
          auto_return:'approved',payment_methods:{excluded_payment_types:[{id:'ticket'},{id:'atm'}]},
          notification_url:origin+'/api/webhook?source_news=webhooks'
        });
      } catch (error) {
        await database('orders?id=eq.'+order.id+'&status=eq.pending','PATCH',{status:'canceled'});
        throw error;
      }
      await database('orders?id=eq.'+order.id,'PATCH',{preference_id:preference.id});
      return send({url:preference.init_point});
    }

    if (!account.admin) fail(403,'Acceso reservado a administración.');
    if (get && action === 'admin') {
      const [products,orders,extraPayments] = await Promise.all([
        database('products?select=*&order=created_at.desc&limit=500'),
        database('orders?select=id,email,items,total,status,created_at,fulfilled_at,expires_at&order=created_at.desc&limit=200'),
        database('extra_payments?select=*&order=created_at.desc&limit=100')
      ]);
      return send({products,orders,extraPayments});
    }
    if (post && action === 'product') {
      const {id, name, model, description, price, stock, active, photo, removeImage, expectedStock} = body;
      if (id && (!uuid.test(id) || !Number.isInteger(expectedStock))) fail(400,'Producto inválido.');
      if (typeof name !== 'string' || !name.trim() || name.length > 100 || typeof model !== 'string' ||
          !model.trim() || model.length > 80 || typeof description !== 'string' || description.length > 1200 ||
          !Number.isInteger(price) || price < 1 || price > 10000000 || !Number.isInteger(stock) || stock < 0 || stock > 100000 ||
          typeof active !== 'boolean') fail(400,'Revisá el nombre, modelo, precio y stock.');
      const product = {name:name.trim(),model:model.trim(),description:description.trim(),price,stock,active};
      if (photo) product.image = await uploadImage(photo);
      else if (removeImage) product.image = null;
      const rows = await database('products'+(id ? '?id=eq.'+id+'&stock=eq.'+expectedStock : ''),id ? 'PATCH' : 'POST',product,true);
      if (!rows?.length) fail(409,'El inventario cambió. Recargá el panel y volvé a editar.');
      return send({ok:true});
    }
    if (post && action === 'fulfill') {
      if (!uuid.test(body.id || '')) fail(400,'Pedido inválido.');
      const rows = await database('orders?id=eq.'+body.id+'&status=eq.paid&fulfilled_at=is.null','PATCH',
        {fulfilled_at:new Date().toISOString()},true);
      if (!rows?.length) fail(409,'El pedido ya se entregó o el pago cambió de estado.');
      return send({ok:true});
    }
    fail(404,'Operación no encontrada.');
  } catch (error) {
    if (error instanceof SyntaxError) return send({error:'Solicitud inválida.'},400);
    return send({error:error instanceof RequestError ? error.message : 'Ocurrió un problema. Probá de nuevo.'},error.status || 500);
  }
}
