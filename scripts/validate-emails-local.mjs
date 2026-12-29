// E-mails de pedido: fila (recebido, pago, aviso ao produtor, enviado, entregue, sem duplicar), datas do rastreio avançando o status,
// "enviado" superado pela entrega, reserva travada, assinatura própria da Edge Function order-emails.
// Só no Supabase local (a função nunca envia de verdade lá). Usa pedidos sintéticos e apaga tudo ao final.
// Uso: MELHOR_ENVIO_CRON_SECRET=<o do env do functions serve> npm run validate:emails
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const projectId = readFileSync("supabase/config.toml", "utf8").match(/^project_id = "(.+)"/m)[1];
const sql = (query) => execFileSync("docker", ["exec", `supabase_db_${projectId}`, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tAc", query], { encoding: "utf8" }).trim();
const secret = process.env.MELHOR_ENVIO_CRON_SECRET;
assert.ok(secret, "Informe MELHOR_ENVIO_CRON_SECRET (o mesmo do functions serve local).");
const url = "http://127.0.0.1:54321/functions/v1/order-emails";
const sign = (purpose) => {
  const ts = String(Math.floor(Date.now() / 1000));
  return { "x-cron-timestamp": ts, "x-cron-signature": createHmac("sha256", secret).update(`${ts}:${purpose}`).digest("hex") };
};
const run = async () => {
  const response = await fetch(url, { method: "POST", headers: sign("order-emails") });
  assert.equal(response.status, 200);
  return response.json();
};

const template = sql("select o.id || ',' || s.id from public.orders o join public.shipments s on s.order_id = o.id limit 1").split(",");
assert.equal(template.length, 2, "Precisa de um pedido local com remessa para copiar.");
const created = [];
// Pedido sintético (aguardando pagamento) com uma remessa copiada da de exemplo
function syntheticOrder(snapshot) {
  const order = sql(`insert into public.orders (customer_id, status, subtotal_amount_cents, shipping_amount_cents, total_amount_cents, customer_snapshot, shipping_address_snapshot, idempotency_key)
    select customer_id, 'draft', 100, 0, 100, ${snapshot}, shipping_address_snapshot, 'validate-emails-' || gen_random_uuid()
    from public.orders where id = '${template[0]}' returning id`).split("\n")[0];
  created.push(order);
  const shipment = sql(`insert into public.shipments (order_id, producer_id, status, origin_address_snapshot, destination_address_snapshot, package_snapshot, shipping_amount_cents)
    select '${order}', producer_id, 'label_created', origin_address_snapshot, destination_address_snapshot, package_snapshot, 0
    from public.shipments where id = '${template[1]}' returning id`).split("\n")[0];
  sql(`insert into public.order_items (order_id, product_id, producer_id, product_name, product_snapshot, unit_price_cents, quantity)
    select '${order}', product_id, producer_id, product_name, product_snapshot, unit_price_cents, quantity
    from public.order_items where order_id = '${template[0]}'`);
  sql(`update public.orders set status = 'awaiting_payment' where id = '${order}'`);
  return { order, shipment };
}
const queue = (order) => sql(`select string_agg(kind || ':' || status, ',' order by kind) from public.order_emails where order_id = '${order}'`) || null;
const shipmentStatus = (id) => sql(`select status from public.shipments where id = '${id}'`);

try {
  // Fila global limpa de pendências antigas, para o worker só ver as deste teste
  assert.equal(sql("select count(*) from public.order_emails where status in ('pending', 'sending')"), "0", "Há e-mails pendentes na fila local; limpe antes.");

  const a = syntheticOrder("jsonb_set(customer_snapshot, '{email}', '\"cliente@example.invalid\"')");
  const noEmail = syntheticOrder("customer_snapshot - 'email'");

  // Pagamento
  assert.equal(queue(a.order), "order_created:pending");
  // Nova tentativa de pagamento não repete o aviso
  sql(`update public.orders set status = 'payment_failed' where id = '${a.order}'`);
  sql(`update public.orders set status = 'awaiting_payment' where id = '${a.order}'`);
  assert.equal(queue(a.order), "order_created:pending");
  let result = await run();
  assert.deepEqual(result, { sent: 1, retry: 0, failed: 1, skipped: 0, unsaved: 0 }, JSON.stringify(result));
  // Pago antes de o "recebido" sair: ele é descartado
  const fast = syntheticOrder("jsonb_set(customer_snapshot, '{email}', '\"cliente@example.invalid\"')");
  sql(`update public.orders set status = 'paid', paid_at = now() where id = '${fast.order}'`);
  result = await run();
  assert.equal(result.skipped, 1, JSON.stringify(result));
  assert.equal(queue(fast.order), "order_paid:sent,order_created:skipped,producer_order_paid:sent,admin_order_paid:sent");
  sql(`update public.orders set status = 'paid', paid_at = now() where id in ('${a.order}', '${noEmail.order}')`);
  assert.equal(queue(a.order), "order_paid:pending,order_created:sent,producer_order_paid:pending,admin_order_paid:pending");

  // Data de envio do rastreio (sem mudar o status) avança o status e entra na fila; repetir não duplica
  sql(`update public.shipments set shipped_at = now() where id = '${a.shipment}'`);
  sql(`update public.shipments set shipped_at = now() where id = '${a.shipment}'`);
  assert.equal(shipmentStatus(a.shipment), "shipped");
  assert.equal(queue(a.order), "order_paid:pending,shipment_shipped:pending,order_created:sent,producer_order_paid:pending,admin_order_paid:pending");

  // Sem assinatura, ou com a de outra tarefa, não envia nada
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
  assert.equal((await fetch(url, { method: "POST", headers: sign("scheduled-refresh") })).status, 401);

  // Entrega registrada antes de o "enviado" sair: o "enviado" é descartado, o de entrega sai
  sql(`update public.shipments set delivered_at = now() where id = '${a.shipment}'`);
  assert.equal(shipmentStatus(a.shipment), "delivered");
  result = await run();
  assert.deepEqual(result, { sent: 6, retry: 0, failed: 1, skipped: 1, unsaved: 0 }, JSON.stringify(result));
  assert.equal(queue(a.order), "order_paid:sent,shipment_shipped:skipped,shipment_delivered:sent,order_created:sent,producer_order_paid:sent,admin_order_paid:sent");
  assert.equal(queue(noEmail.order), "order_paid:failed,order_created:failed,producer_order_paid:sent,admin_order_paid:sent");
  assert.equal(sql(`select last_error from public.order_emails where order_id = '${noEmail.order}' and kind = 'order_paid'`), "NO_CUSTOMER_EMAIL");

  // Enviado e entregue na mesma atualização (marcar direto como entregue): só o de entrega
  sql(`update public.shipments set shipped_at = now(), delivered_at = now() where id = '${noEmail.shipment}'`);
  assert.equal(queue(noEmail.order), "order_paid:failed,shipment_delivered:pending,order_created:failed,producer_order_paid:sent,admin_order_paid:sent");

  // Reserva que travou (worker caiu) volta depois de 10 min, contando uma tentativa
  sql(`update public.order_emails set status = 'sending', claimed_at = now() - interval '11 minutes' where order_id = '${noEmail.order}' and kind = 'shipment_delivered'`);
  result = await run();
  assert.equal(result.failed, 1, JSON.stringify(result));
  assert.equal(sql(`select attempts from public.order_emails where order_id = '${noEmail.order}' and kind = 'shipment_delivered'`), "2");

  // A função caiu com um lote na fila: só o e-mail em andamento fica reservado, os outros seguem intactos
  const c = syntheticOrder("jsonb_set(customer_snapshot, '{email}', '\"cliente@example.invalid\"')");
  sql(`update public.orders set status = 'paid', paid_at = now() where id = '${c.order}'`);
  sql(`update public.shipments set shipped_at = now() where id = '${c.shipment}'`);
  assert.equal(sql("select count(*) from public.claim_order_emails(1)"), "1");
  assert.equal(sql(`select string_agg(kind || ':' || status || ':' || attempts, ',' order by kind) from public.order_emails where order_id = '${c.order}'`),
    "order_paid:pending:0,shipment_shipped:pending:0,order_created:sending:0,producer_order_paid:pending:0,admin_order_paid:pending:0");
  sql(`update public.order_emails set claimed_at = now() - interval '11 minutes' where order_id = '${c.order}' and status = 'sending'`);
  result = await run();
  assert.equal(result.sent, 4, JSON.stringify(result));
  assert.equal(queue(c.order), "order_paid:sent,shipment_shipped:sent,order_created:skipped,producer_order_paid:sent,admin_order_paid:sent");

  // O que já saiu não sai de novo; usuários comuns não leem a fila
  assert.deepEqual(await run(), { sent: 0, retry: 0, failed: 0, skipped: 0, unsaved: 0 });
  assert.equal(sql("select has_table_privilege('authenticated', 'public.order_emails', 'select')"), "f");
  console.log("✓ Fila sem duplicar; datas do rastreio avançam o status; enviado superado pela entrega; reserva travada volta; assinatura própria.");
} finally {
  if (created.length) sql(`delete from public.orders where id in (${created.map((id) => `'${id}'`).join(",")})`);
}
