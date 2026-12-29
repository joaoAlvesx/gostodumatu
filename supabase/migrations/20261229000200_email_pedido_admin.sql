-- Aviso de pedido pago também para a loja (endereço fixo na Edge Function order-emails), um por pedido.
alter type public.order_email_kind add value if not exists 'admin_order_paid';

create or replace function public.enqueue_order_paid_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    insert into public.order_emails(order_id, kind) values (new.id, 'order_paid'), (new.id, 'admin_order_paid')
    on conflict do nothing;
    insert into public.order_emails(order_id, shipment_id, kind)
    select new.id, s.id, 'producer_order_paid' from public.shipments s
    where s.order_id = new.id and s.status <> 'cancelled'
    on conflict do nothing;
  end if;
  return new;
end;
$$;

-- Com "id in (select ... limit)", o Postgres pode reavaliar o limite a cada linha quando a tabela é pequena
-- e reservar e-mails a mais, que ficavam presos 10 minutos. O array é calculado uma única vez.
create or replace function public.claim_order_emails(batch_size int default 20)
returns setof public.order_emails
language plpgsql security definer set search_path = '' as $$
begin
  update public.order_emails set status = 'failed', last_error = 'STUCK_SENDING'
  where status = 'sending' and claimed_at < now() - interval '10 minutes' and attempts >= 4;
  return query
  update public.order_emails e set status = 'sending', claimed_at = now(),
    attempts = e.attempts + case when e.status = 'sending' then 1 else 0 end
  where e.id = any(array(
    select q.id from public.order_emails q
    where public.order_email_ready(q)
    order by q.created_at
    limit batch_size
    for update skip locked
  ))
  returning e.*;
end;
$$;
