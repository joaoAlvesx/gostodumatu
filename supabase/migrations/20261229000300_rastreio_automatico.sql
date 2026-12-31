-- Rastreio automático: a cada 4 horas o pg_cron chama a Edge Function fulfillment-worker (ação "sync"),
-- assinada com o mesmo segredo e na mesma base de URL dos e-mails de pedido.
create function public.request_tracking_sync()
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  emails_url text;
  cron_secret text;
  request_timestamp text := floor(extract(epoch from now()))::bigint::text;
begin
  if not exists (select 1 from public.shipments where label_url is not null and status in ('label_created', 'shipped')) then
    return null;
  end if;
  select decrypted_secret into emails_url from vault.decrypted_secrets where name = 'order_emails_url';
  select decrypted_secret into cron_secret from vault.decrypted_secrets where name = 'melhor_envio_cron_secret';
  if emails_url is null or cron_secret is null then
    raise notice 'order_emails_url/melhor_envio_cron_secret ausentes no Vault; rastreio automático parado';
    return null;
  end if;
  return net.http_post(
    url := regexp_replace(emails_url, '/order-emails/?$', '/fulfillment-worker'),
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-cron-timestamp', request_timestamp,
      'x-cron-signature', encode(extensions.hmac(request_timestamp || ':tracking-sync', cron_secret, 'sha256'), 'hex')
    ),
    body := '{"action":"sync"}'::jsonb,
    timeout_milliseconds := 60000
  );
end;
$$;
revoke all on function public.request_tracking_sync() from public, anon, authenticated;
grant execute on function public.request_tracking_sync() to service_role;

do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron unavailable; schedule tracking sync externally';
    return;
  end if;
  perform cron.unschedule(jobid) from cron.job where jobname = 'sync-shipment-tracking';
  perform cron.schedule('sync-shipment-tracking', '17 */4 * * *', $job$select public.request_tracking_sync();$job$);
exception when insufficient_privilege then
  raise notice 'pg_cron unavailable; schedule tracking sync externally';
end;
$$;
