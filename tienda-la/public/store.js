if (location.hash.startsWith('#access_token=') || location.hash.startsWith('#error=')) {
  history.replaceState(null,'','/?view=cuenta');
}

const byId = id => document.getElementById(id);
const view = byId('view');
const query = new URLSearchParams(location.search);
const money = new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS',maximumFractionDigits:0});
const statuses = {pending:'Pendiente de pago',paid:'Pagado',expired:'Vencido',canceled:'Cancelado',review:'Pago recibido · requiere revisión',refunded:'Reembolsado o contracargado'};
let cart;
try {
  cart = JSON.parse(localStorage.getItem('la-cart') || '{}');
  if (!cart || Array.isArray(cart) || typeof cart !== 'object') cart = {};
} catch { cart = {}; }
let catalog = {products:[]};
let user = {};

function el(tag,attributes={},...children) {
  const node = document.createElement(tag);
  for (const [key,value] of Object.entries(attributes)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2),value);
    else if (value !== false && value != null) node.setAttribute(key,value === true ? '' : value);
  }
  node.append(...children.flat().filter(item=>item != null));
  return node;
}

function format(price) { return money.format(price); }
function link(text,href,kind) { return el('a',{href,class:kind},text); }
function button(text,fn,kind='secondary') { return el('button',{type:'button',class:kind,onclick:fn},text); }
function message() { return el('p',{class:'status',role:'status'}); }

async function api(action,body) {
  const response = await fetch('/api/store?action='+encodeURIComponent(action),body === undefined ? {} : {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'No se pudo completar la operación.');
  return data;
}

function badge() {
  byId('bag-count').textContent = Object.values(cart).reduce((sum,value)=>sum+(Number(value)||0),0);
}

function saveCart() {
  localStorage.setItem('la-cart',JSON.stringify(cart));
  badge();
}

function heading(title) {
  view.replaceChildren(el('h2',{},title));
}

function drawProducts() {
  const list = byId('products');
  const selected = byId('model').value;
  const products = catalog.products.filter(product=>!selected || product.model === selected);
  if (!products.length) {
    list.replaceChildren(el('div',{class:'empty'},catalog.ready ? 'Todavía no hay productos para mostrar.' : 'El catálogo estará disponible próximamente.'));
    return;
  }
  list.replaceChildren(...products.map(product=>{
    const photo = product.image ? el('img',{src:product.image,alt:product.name,loading:'lazy'}) : el('div',{class:'photo-placeholder','aria-hidden':'true'});
    const control = button(product.stock ? 'Agregar al carrito' : 'Agotado',()=>{
      const maximum = Math.min(product.stock,10);
      cart[product.id] = Math.min(maximum,(Number(cart[product.id])||0)+1);
      saveCart();
      control.textContent = 'En carrito ('+cart[product.id]+')';
    },'primary');
    control.disabled = !product.stock;
    return el('article',{class:'product'},photo,el('div',{class:'product-body'},
      el('small',{},product.model),el('h3',{},product.name),
      product.description && el('p',{class:'muted'},product.description),el('strong',{},format(product.price)),control));
  }));
}

function goToPayment(url) {
  const destination = new URL(url);
  if (destination.protocol !== 'https:' || !/(^|\.)(mercadopago\.com(\.ar)?|mercadolibre\.com\.ar)$/.test(destination.hostname))
    throw new Error('El enlace de pago es inválido.');
  location.assign(destination.href);
}

function drawCart() {
  heading('Carrito');
  const note = message();
  const items = Object.keys(cart).map(id=>catalog.products.find(product=>product.id===id)).filter(Boolean);
  if (items.length !== Object.keys(cart).length) {
    for (const id of Object.keys(cart)) if (!catalog.products.some(product=>product.id===id)) delete cart[id];
    saveCart();
    note.textContent = 'El carrito se actualizó porque algunos productos ya no están publicados.';
  }
  if (!items.length) {
    view.append(el('div',{class:'empty stack'},note,'Tu carrito está vacío.',link('Ir al catálogo','/#catalogo','button')));
    return;
  }
  const subtotal = items.reduce((sum,item)=>sum+item.price*cart[item.id],0);
  const card = el('div',{class:'card stack'});
  for (const item of items) {
    const selector = el('select',{'aria-label':'Cantidad de '+item.name,onchange:event=>{
      cart[item.id] = Number(event.target.value);
      saveCart();
      drawCart();
    }});
    const max = Math.min(item.stock,10);
    for (let count=1;count<=max;count++) selector.append(el('option',{value:count,selected:cart[item.id]===count},String(count)));
    if (cart[item.id]>max) selector.prepend(el('option',{selected:true,disabled:true},cart[item.id]+' · stock insuficiente'));
    card.append(el('div',{class:'row'},el('div',{},el('strong',{},item.name),el('small',{},item.model+' · '+format(item.price))),
      el('div',{class:'actions'},selector,button('Quitar',()=>{delete cart[item.id];saveCart();drawCart();}))));
  }
  card.append(el('strong',{},'Total '+format(subtotal)),
    el('p',{class:'muted'},'Coordinamos la entrega en Rosario por correo después del pago.'),note);
  if (!catalog.payments) card.append(el('p',{class:'muted'},'Los pagos online estarán disponibles próximamente.'));
  else if (!user.email) card.append(link('Ingresar para pagar','/?view=cuenta&volver=carrito','button'));
  else {
    const pay = button('Pagar con Mercado Pago',async()=>{
      pay.disabled=true;
      note.textContent='Preparando el pago…';
      try {
        const result = await api('checkout',{cart:items.map(item=>({id:item.id,quantity:cart[item.id]}))});
        goToPayment(result.url);
      } catch(error){ note.textContent=error.message;pay.disabled=false; }
    },'primary');
    pay.disabled = items.some(item=>cart[item.id]>Math.min(item.stock,10));
    card.append(pay);
  }
  view.append(card);
}

function field(label,name,options={}) {
  return el('label',{},label,el(options.rows?'textarea':'input',{name,...options}));
}

function formValues(form) { return Object.fromEntries(new FormData(form)); }

function authForm(mode='login') {
  heading(mode==='signup'?'Crear cuenta':mode==='recover'?'Recuperar contraseña':mode==='verify'?'Confirmar código':'Mi cuenta');
  const note = message();
  const form = el('form',{class:'card stack form'},field('Correo electrónico','email',{type:'email',autocomplete:'email',required:true}));
  if (mode==='login'||mode==='signup') form.append(field('Contraseña','password',{type:'password',required:true,minlength:10,maxlength:72,
    autocomplete:mode==='login'?'current-password':'new-password'}));
  if (mode==='verify') form.append(field('Código enviado por correo','code',{inputmode:'numeric',autocomplete:'one-time-code',required:true}));
  const submit = el('button',{class:'primary'}, {login:'Ingresar',signup:'Crear cuenta',recover:'Enviar código',verify:'Confirmar código'}[mode]);
  form.append(note,submit,el('div',{class:'actions'},
    mode==='login' ? [button('Crear cuenta',()=>authForm('signup')),button('Olvidé mi contraseña',()=>authForm('recover'))]
      : [button('Volver a ingresar',()=>authForm()),...(mode==='recover'?[button('Ya tengo un código',()=>authForm('verify'))]:[])]));
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    submit.disabled=true;
    note.textContent='';
    try {
      const result=await api(mode,formValues(form));
      if(mode==='login') location.assign(query.get('volver')==='carrito'?'/?view=carrito':'/?view=cuenta');
      else if(mode==='verify') { heading('Crear una contraseña nueva'); view.append(passwordForm(true)); }
      else note.textContent=result.message;
    } catch(error){note.textContent=error.message;}
    finally {submit.disabled=false;}
  });
  view.append(form);
}

function passwordForm(recovery=false) {
  const note=message();
  const form=el('form',{class:'card form stack'},field('Contraseña nueva','password',{type:'password',autocomplete:'new-password',minlength:10,maxlength:72,required:true}),el('button',{class:'primary'},'Guardar contraseña'),note);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    try {
      note.textContent=(await api('password',formValues(form))).message;
      form.reset();
      if (recovery) view.append(link('Ir a mi cuenta','/?view=cuenta','button'));
    }catch(error){note.textContent=error.message;}
  });
  return form;
}

function orderCard(order,admin=false) {
  const expired=order.status==='pending' && Date.parse(order.expires_at)<=Date.now();
  const status=expired?'expired':order.status;
  const note=message();
  const card=el('article',{class:'card stack'},
    el('strong',{},'Pedido '+order.id.slice(0,8).toUpperCase()+' · '+format(order.total)),
    el('small',{},new Date(order.created_at).toLocaleString('es-AR',{timeZone:'America/Argentina/Buenos_Aires'})),
    el('p',{class:'status'},order.fulfilled_at && status==='paid'?'Entregado':statuses[status]),
    el('ul',{},order.items.map(item=>el('li',{},item.quantity+' × '+item.name+' · '+item.model))),
    admin && order.email ? el('p',{},order.email) : null,note);
  if (!admin && status==='pending' && order.preference_id) card.append(button('Continuar pago',async event=>{
    event.currentTarget.disabled=true;
    const control=event.currentTarget;
    try {goToPayment((await api('resume',{id:order.id})).url);}
    catch(error){note.textContent=error.message;control.disabled=false;}
  }));
  if (admin && status==='paid' && !order.fulfilled_at) card.append(button('Marcar como entregado',async()=>{
    try {await api('fulfill',{id:order.id}); await drawAdmin();}
    catch(error){note.textContent=error.message;}
  }));
  return card;
}

async function drawAccount() {
  if (!user.email) return authForm();
  heading('Mi cuenta');
  view.append(el('div',{class:'stack'},el('div',{class:'actions'},el('strong',{},user.email),button('Cerrar sesión',async()=>{
    try {await api('logout',{});location.assign('/');}
    catch(error){view.append(el('p',{role:'status'},error.message));}
  })),el('details',{class:'card'},el('summary',{},'Cambiar contraseña'),passwordForm()),el('h3',{},'Mis pedidos')));
  if(query.has('retorno')) view.append(el('p',{class:'muted'},'El estado se actualiza cuando Mercado Pago confirma el pago.'),link('Actualizar pedidos','/?view=cuenta'));
  const orders=await api('orders');
  view.append(el('div',{class:'stack'},orders.length?orders.map(order=>orderCard(order)):[el('p',{class:'muted'},'Todavía no tenés pedidos.')]));
}

async function toBase64(file) {
  if (file.size>2097152) throw new Error('La imagen debe pesar hasta 2 MB.');
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.onerror=()=>reject(new Error('No se pudo leer la imagen.'));
    reader.readAsDataURL(file);
  });
}

function productForm(product={},onSave) {
  const note=message();
  const save=el('button',{class:'primary'},'Guardar producto');
  const form=el('form',{class:'card stack form'},
    el('h3',{},product.id?'Editar producto':'Nuevo producto'),
    field('Nombre','name',{value:product.name,required:true,maxlength:100}),
    field('Modelo de iPhone','model',{value:product.model,required:true,maxlength:80}),
    el('label',{},'Descripción',el('textarea',{name:'description',rows:3,maxlength:1200},product.description||'')),
    field('Precio en pesos','price',{type:'number',min:1,max:10000000,required:true,value:product.price}),
    field('Unidades en inventario','stock',{type:'number',min:0,max:100000,required:true,value:product.stock??0}),
    product.image?el('img',{class:'preview-photo',src:product.image,alt:'Imagen actual'}):null,
    field('Foto · JPEG, PNG o WebP hasta 2 MB','photo',{type:'file',accept:'image/jpeg,image/png,image/webp'}),
    product.image?el('label',{class:'check'},el('input',{name:'removeImage',type:'checkbox'}),'Quitar foto actual'):null,
    el('label',{class:'check'},el('input',{name:'active',type:'checkbox',checked:product.active!==false}),'Publicado'),
    note,save);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    save.disabled=true;
    note.textContent='Guardando…';
    try {
      const data=formValues(form);
      await api('product',{...data,id:product.id,expectedStock:product.stock,price:Number(data.price),stock:Number(data.stock),active:!!data.active,
        removeImage:!!data.removeImage,photo:data.photo?.size?await toBase64(data.photo):null});
      await onSave();
    }catch(error){note.textContent=error.message;}
    finally{save.disabled=false;}
  });
  return form;
}

async function drawAdmin(saved=false) {
  heading('Administración');
  if(!user.admin){view.append('Ingresá con una cuenta administradora.',link('Mi cuenta','/?view=cuenta'));return;}
  const data=await api('admin');
  const refresh=()=>drawAdmin(true);
  const editor=el('div',{},productForm({},refresh));
  const products=el('section',{class:'card stack'},el('h3',{},'Inventario'),
    data.products.length?data.products.map(product=>el('div',{class:'row'},
      el('div',{},el('strong',{},product.name),el('small',{},product.model+' · '+format(product.price)+' · '+product.stock+' u. · '+(product.active?'Publicado':'Oculto'))),
      button('Editar',()=>{editor.replaceChildren(productForm(product,refresh));editor.scrollIntoView();}))):'Todavía no cargaste productos.');
  view.append(el('div',{class:'stack'},saved?el('p',{role:'status'},'Producto guardado.'):null,
    editor,products,data.extraPayments.length ? el('section',{class:'card stack'},el('h3',{},'Cobros adicionales para revisar'),
    data.extraPayments.map(payment=>el('p',{},'Pedido '+payment.order_id.slice(0,8).toUpperCase()+' · Pago '+payment.payment_id+' · '+({approved:'Aprobado',refunded:'Reembolsado',charged_back:'Contracargo'}[payment.status])))) : null,el('h3',{},'Pedidos'),data.orders.length?data.orders.map(order=>orderCard(order,true)):'Todavía no hay pedidos.'));
}

async function start() {
  badge();
  const route=query.get('view');
  if(route){
    byId('home').hidden=true;
    view.hidden=false;
  }
  try {
    catalog=await api('catalog');
    if(catalog.ready){
      try {user=await api('me');}
      catch(error){ if(route) throw error; }
    }
    byId('admin-link').hidden=!user.admin;
    if(route==='cuenta'){
      if(!catalog.ready){heading('Mi cuenta');view.append('El registro estará disponible próximamente.');}
      else await drawAccount();
    }else if(route==='admin') await drawAdmin();
    else if(route==='carrito') {
      if(catalog.ready) drawCart();
      else {heading('Carrito');view.append('El catálogo estará disponible próximamente.');}
    }else if(route==='privacidad'){
      heading('Privacidad');
      view.append(el('div',{class:'card stack'},
        el('p',{},'Usamos tu correo para gestionar el acceso, registrar tus pedidos y coordinar la entrega. La tienda guarda una cookie de sesión y el carrito en tu navegador.'),
        el('p',{},'Supabase procesa los datos de cuenta y de pedidos. Mercado Pago procesa el cobro en su plataforma. LA Accesorios registra la referencia y el estado del pago.'),
        el('p',{},'Para consultar, corregir o pedir la eliminación de tus datos, contactá a LA Accesorios por Instagram.'),
        link('@accesorios.laa','https://www.instagram.com/accesorios.laa/','button')));
    }else{
      byId('home').hidden=false;
      view.hidden=true;
      const select=byId('model');
      for(const model of [...new Set(catalog.products.map(p=>p.model))].sort()) select.append(el('option',{value:model},model));
      byId('filter').hidden=!catalog.products.length;
      select.addEventListener('change',drawProducts);
      drawProducts();
    }
  }catch(error){
    if(route) {heading('LA Accesorios');view.append(el('p',{role:'status'},error.message));}
    else byId('products').textContent=error.message;
  }
}
start();
