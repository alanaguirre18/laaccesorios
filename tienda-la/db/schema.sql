begin;

create table public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  model text not null check (char_length(model) between 1 and 80),
  description text not null default '',
  price integer not null check (price between 1 and 10000000),
  stock integer not null check (stock between 0 and 100000),
  image text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table public.admins (user_id uuid primary key references auth.users(id) on delete cascade);
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  email text not null,
  items jsonb not null,
  total integer not null check (total > 0),
  status text not null default 'pending' check (status in ('pending','expired','paid','review','refunded','canceled')),
  preference_id text,
  payment_id text unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  fulfilled_at timestamptz
);
create table public.extra_payments (
  payment_id text primary key,
  order_id uuid not null references public.orders(id),
  status text not null,
  created_at timestamptz not null default now()
);
create index orders_user_created on public.orders(user_id,created_at desc);
create index orders_pending_expires on public.orders(expires_at) where status = 'pending';

alter table public.products enable row level security;
alter table public.admins enable row level security;
alter table public.orders enable row level security;
alter table public.extra_payments enable row level security;
revoke all on table public.products,public.admins,public.orders,public.extra_payments from anon,authenticated;
grant all on table public.products,public.admins,public.orders,public.extra_payments to service_role;

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('catalog','catalog',true,2097152,array['image/jpeg','image/png','image/webp']);

-- Expired reservations stop counting against availability without a cron job.
create function public.catalog_products()
returns table(id uuid,name text,model text,description text,price integer,stock integer,image text)
language sql stable set search_path = '' as $$
  select p.id,p.name,p.model,p.description,p.price,
    greatest(0, p.stock - coalesce((select sum((i->>'quantity')::int)
      from public.orders o cross join lateral jsonb_array_elements(o.items) i
      where o.status='pending' and o.expires_at > now() and (i->>'id')::uuid=p.id),0))::int,
    p.image
  from public.products p where p.active order by p.created_at desc;
$$;

create function public.reserve_order(buyer uuid,buyer_email text, cart jsonb)
returns public.orders language plpgsql set search_path = '' as $$
declare
  product public.products;
  line record;
  available integer;
  snapshot jsonb := '[]';
  amount integer := 0;
  new_order public.orders;
begin
  perform pg_advisory_xact_lock(hashtextextended(buyer::text,0));
  if (select count(*) from public.orders where user_id=buyer and status='pending' and expires_at>now()) >= 2 then
    raise exception 'Ya tenés dos pagos pendientes. Revisalos desde Mi cuenta.';
  end if;
  for line in select * from jsonb_to_recordset(cart) as c(id uuid,quantity int) order by id loop
    select * into product from public.products where id=line.id for update;
    if not found or not product.active then raise exception 'Un producto ya no está disponible.'; end if;
    select stock into available from public.catalog_products() where id=line.id;
    if line.quantity < 1 or line.quantity > coalesce(available,0) then
      raise exception 'Stock insuficiente para %.', product.name;
    end if;
    snapshot := snapshot || jsonb_build_array(jsonb_build_object(
      'id',product.id,'name',product.name,'model',product.model,'price',product.price,'quantity',line.quantity));
    amount := amount + product.price * line.quantity;
  end loop;
  insert into public.orders(user_id,email,items,total,expires_at)
    values (buyer,buyer_email,snapshot,amount,now()+interval '30 minutes') returning * into new_order;
  return new_order;
end;
$$;

create function public.apply_payment(order_ref uuid,mp_id text,mp_status text,mp_amount numeric,mp_currency text)
returns void language plpgsql set search_path = '' as $$
declare
  purchase public.orders;
  can_fulfill boolean;
begin
  select * into purchase from public.orders where id=order_ref for update;
  if not found or purchase.total<>mp_amount or mp_currency<>'ARS' then return; end if;
  if mp_status in ('charged_back','refunded') and purchase.payment_id=mp_id then
    update public.orders set status='refunded' where id=order_ref;
    return;
  end if;
  if purchase.payment_id=mp_id then return; end if;
  if purchase.payment_id is not null and mp_status in ('approved','refunded','charged_back') then
    insert into public.extra_payments(payment_id,order_id,status) values(mp_id,order_ref,mp_status)
    on conflict(payment_id) do update set status=excluded.status;
    return;
  end if;
  if mp_status<>'approved' then return; end if;
  perform p.id from public.products p
    join jsonb_to_recordset(purchase.items) as i(id uuid,quantity int) on i.id=p.id
    order by p.id for update of p;
  select bool_and(p.stock >= i.quantity + coalesce((
    select sum((other_item->>'quantity')::int) from public.orders other_order
    cross join lateral jsonb_array_elements(other_order.items) other_item
    where other_order.id<>order_ref and other_order.status='pending' and other_order.expires_at>now()
    and (other_item->>'id')::uuid=p.id
  ),0)) into can_fulfill
  from jsonb_to_recordset(purchase.items) as i(id uuid,quantity int)
  left join public.products p on i.id=p.id;
  if can_fulfill then
    update public.products p set stock=p.stock-i.quantity
      from jsonb_to_recordset(purchase.items) as i(id uuid,quantity int) where p.id=i.id;
  end if;
  update public.orders set status=case when can_fulfill then 'paid' else 'review' end,
    payment_id=mp_id where id=order_ref;
end;
$$;

revoke execute on function public.catalog_products(), public.reserve_order(uuid,text,jsonb),
  public.apply_payment(uuid,text,text,numeric,text) from public,anon,authenticated;
grant execute on function public.catalog_products(), public.reserve_order(uuid,text,jsonb),
  public.apply_payment(uuid,text,text,numeric,text) to service_role;
commit;
