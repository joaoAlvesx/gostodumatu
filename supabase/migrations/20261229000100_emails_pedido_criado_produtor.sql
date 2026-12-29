-- Mais dois e-mails na fila order_emails: pedido recebido (cliente, ainda sem pagamento) e
-- novo pedido pago (cada produtor, só com os itens dele). Envio e agendamento seguem os mesmos.
alter type public.order_email_kind add value if not exists 'order_created';
alter type public.order_email_kind add value if not exists 'producer_order_paid';

-- Só na criação (draft -> awaiting_payment): nova tentativa de pagamento ou nova reserva não repete o aviso.
create function public.enqueue_order_created_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'awaiting_payment' and old.status = 'draft' then
    insert into public.order_emails(order_id, kind) values (new.id, 'order_created') on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger enqueue_order_created_email after update of status on public.orders
  for each row execute function public.enqueue_order_created_email();

create or replace function public.enqueue_order_paid_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    insert into public.order_emails(order_id, kind) values (new.id, 'order_paid') on conflict do nothing;
    insert into public.order_emails(order_id, shipment_id, kind)
    select new.id, s.id, 'producer_order_paid' from public.shipments s
    where s.order_id = new.id and s.status <> 'cancelled'
    on conflict do nothing;
  end if;
  return new;
end;
$$;
