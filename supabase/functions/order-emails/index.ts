// Envia a fila order_emails pelo Resend. Chamada pelo pg_cron (migration emails_pedido), assinada
// com MELHOR_ENVIO_CRON_SECRET e finalidade "order-emails"; sem sessão de usuário.
import { errorResponse, jsonResponse } from "../_shared/http.ts";
import { validCronSignature } from "../_shared/melhor-envio.ts";
import { buildOrderEmail, type EmailKind } from "../_shared/order-emails.ts";
import { isLocalSupabase } from "../_shared/mercado-pago.ts";
import { createAdminClient } from "../_shared/supabase.ts";

const FROM = "Gostodumatu <pedidos@mail.gostodumatu.com.br>";
const REPLY_TO = "contato@gostodumatu.com.br";
// Aviso de pedido pago para a loja
const ADMIN_TO = "contato@gostodumatu.com.br";
const MAX_ATTEMPTS = 5;
const BATCH_SIZE = 20;

type QueueRow = { id: string; order_id: string; shipment_id: string | null; kind: EmailKind; attempts: number };
type Admin = ReturnType<typeof createAdminClient>;

// Mensagens só com códigos: nada de corpo de resposta ou erro bruto (podem conter o e-mail do cliente)
class PermanentError extends Error {}
class RetryError extends Error {}
class SupersededError extends Error {}

async function loadShipment(admin: Admin, id: string) {
  const { data, error } = await admin.from("shipments")
    .select("producer_id, carrier, tracking_code, delivered_at, destination_address_snapshot, producers(name, user_id)").eq("id", id).single();
  if (error) throw error;
  return data;
}

// E-mail operacional do perfil de envio; sem ele, o do login do produtor
async function loadProducerContact(admin: Admin, producerId: string, userId: string | null) {
  const { data: profile, error } = await admin.from("producer_fulfillment_profiles")
    .select("contact_name, contact_email").eq("producer_id", producerId).maybeSingle();
  if (error) throw error;
  let email = String(profile?.contact_email ?? "").trim();
  if (!email && userId) {
    const { data, error: userError } = await admin.auth.admin.getUserById(userId);
    if (userError) throw userError;
    email = data.user?.email ?? "";
  }
  if (!email) throw new PermanentError("NO_PRODUCER_EMAIL");
  return { email, name: profile?.contact_name ?? null };
}

async function render(admin: Admin, row: QueueRow) {
  const { data: order, error } = await admin.from("orders")
    .select("order_number, status, total_amount_cents, customer_snapshot, shipping_address_snapshot").eq("id", row.order_id).single();
  if (error) throw error;
  if (row.kind === "order_created") {
    // Já pago (o e-mail de pagamento basta), expirado ou recusado antes de este sair
    if (order.status !== "awaiting_payment") throw new SupersededError("NOT_AWAITING_PAYMENT");
  } else if (order.status !== "paid") throw new PermanentError("ORDER_NOT_PAID");

  // producers vem como objeto (muitos-para-um); a inferência sem tipos gerados diz array
  type Shipment = { producer_id: string; carrier: string | null; tracking_code: string | null; delivered_at: string | null; destination_address_snapshot: Record<string, string | null>; producers: { name: string; user_id: string | null } | null };
  const shipment = row.shipment_id ? await loadShipment(admin, row.shipment_id) as unknown as Shipment : null;
  // "Enviado" atrasado (nova tentativa) depois de a entrega já ter sido registrada: o cliente já sabe
  if (row.kind === "shipment_shipped" && shipment?.delivered_at) throw new SupersededError("DELIVERED_ALREADY");
  const forProducer = row.kind === "producer_order_paid";
  const customer = order.customer_snapshot;
  const forAdmin = row.kind === "admin_order_paid";
  const recipient = forAdmin ? { email: ADMIN_TO, name: null } : forProducer && shipment
    ? await loadProducerContact(admin, shipment.producer_id, shipment.producers?.user_id ?? null)
    : { email: typeof customer?.email === "string" ? customer.email.trim() : "", name: typeof customer?.name === "string" ? customer.name : null };
  if (!recipient.email) throw new PermanentError("NO_CUSTOMER_EMAIL");
  let items = admin.from("order_items").select("product_name, quantity, line_total_cents")
    .eq("order_id", row.order_id).order("created_at");
  if (shipment) items = items.eq("producer_id", shipment.producer_id);
  const { data: lines, error: itemsError } = await items;
  if (itemsError) throw itemsError;

  const destination = forAdmin ? order.shipping_address_snapshot : shipment?.destination_address_snapshot;
  const appUrl = (Deno.env.get("APP_URL") ?? "https://www.gostodumatu.com.br").replace(/\/$/, "");
  const content = buildOrderEmail({
    kind: row.kind,
    orderNumber: order.order_number,
    orderUrl: forAdmin ? `${appUrl}/admin?aba=orders` : forProducer ? `${appUrl}/admin?pedido=${row.shipment_id}` : `${appUrl}/minha-conta/pedidos/${row.order_id}`,
    greetingName: recipient.name,
    items: lines.map((line) => ({ name: line.product_name, quantity: line.quantity, totalCents: line.line_total_cents })),
    totalCents: forProducer ? lines.reduce((sum, line) => sum + line.line_total_cents, 0)
      : forAdmin || row.kind === "order_paid" || row.kind === "order_created" ? order.total_amount_cents : undefined,
    producerName: shipment?.producers?.name ?? null,
    carrier: shipment?.carrier ?? null,
    trackingCode: shipment?.tracking_code ?? null,
    destination: (forProducer || forAdmin) && destination ? [destination.recipient_name, [destination.city, destination.state].filter(Boolean).join("/")].filter(Boolean).join(" - ") : null,
  });
  return { to: recipient.email, ...content };
}

async function send(row: QueueRow, message: { to: string; subject: string; html: string; text: string }) {
  // No Supabase local nunca envia de verdade: a fila local tem pedidos de teste
  if (Deno.env.get("RESEND_MOCK") === "true" || isLocalSupabase()) {
    console.log(`RESEND_MOCK ${row.kind} pedido ${row.order_id}: ${message.subject}`);
    return;
  }
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) throw new RetryError("RESEND_API_KEY_MISSING");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": `order-email/${row.id}` },
    body: JSON.stringify({ from: FROM, reply_to: REPLY_TO, to: [message.to], subject: message.subject, html: message.html, text: message.text }),
  });
  if (response.ok) return;
  // Só o status e o nome do erro do Resend (ex.: validation_error), nunca a mensagem
  const name = await response.json().then((body) => String(body?.name ?? ""), () => "");
  const detail = `RESEND_${response.status}${/^[a-z_]{1,60}$/.test(name) ? `_${name}` : ""}`;
  // 4xx (endereço inválido, domínio etc.) não melhora com nova tentativa; 429 e 5xx sim
  if (response.status >= 400 && response.status < 500 && response.status !== 429) throw new PermanentError(detail);
  throw new RetryError(detail);
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return errorResponse("METHOD_NOT_ALLOWED", "Use POST.", 405);
  const secret = Deno.env.get("MELHOR_ENVIO_CRON_SECRET") ?? "";
  if (!await validCronSignature(secret, request.headers.get("x-cron-timestamp"), request.headers.get("x-cron-signature"), undefined, "order-emails")) {
    return errorResponse("UNAUTHORIZED", "Assinatura do agendamento inválida ou expirada.", 401);
  }
  const admin = createAdminClient();

  const result = { sent: 0, retry: 0, failed: 0, skipped: 0, unsaved: 0 };
  // Falha ao gravar o resultado: a linha fica em 'sending' e volta em 10 min; a Idempotency-Key evita duplicar
  const save = async (id: string, values: Record<string, unknown>) => {
    const { data, error: saveError } = await admin.from("order_emails").update(values).eq("id", id).eq("status", "sending").select("id");
    if (saveError || data?.length !== 1) {
      console.error(`E-mail ${id}: resultado não gravado`);
      result.unsaved += 1;
      return false;
    }
    return true;
  };
  // Reserva um por vez, logo antes de enviar: se a função cair, só o e-mail em andamento fica travado.
  // A reserva segue a ordem de criação ("enviado" antes de "entregue").
  for (let i = 0; i < BATCH_SIZE; i += 1) {
    const { data: rows, error } = await admin.rpc("claim_order_emails", { batch_size: 1 });
    if (error) return errorResponse("QUEUE_ERROR", "Não foi possível ler a fila de e-mails.", 500);
    const row = (rows as QueueRow[])[0];
    if (!row) break;
    try {
      await send(row, await render(admin, row));
      if (await save(row.id, { status: "sent", sent_at: new Date().toISOString(), last_error: null })) result.sent += 1;
    } catch (failure) {
      if (failure instanceof SupersededError) {
        if (await save(row.id, { status: "skipped", last_error: failure.message })) result.skipped += 1;
        continue;
      }
      const code = failure instanceof PermanentError || failure instanceof RetryError ? failure.message : "INTERNAL_ERROR";
      const attempts = row.attempts + 1;
      const final = failure instanceof PermanentError || attempts >= MAX_ATTEMPTS;
      console.error(`E-mail ${row.id} (${row.kind}) falhou, ${final ? "definitivo" : "nova tentativa"}: ${code}`);
      if (await save(row.id, { status: final ? "failed" : "pending", attempts, last_error: code })) result[final ? "failed" : "retry"] += 1;
    }
  }
  return jsonResponse(result, 200);
});
