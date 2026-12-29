// Textos dos e-mails de pedido. Sem acesso a banco ou rede: testado em order-emails.test.ts.

export type EmailKind = "order_created" | "order_paid" | "producer_order_paid" | "admin_order_paid" | "shipment_shipped" | "shipment_delivered";

export type EmailItem = { name: string; quantity: number; totalCents: number };

export type EmailData = {
  kind: EmailKind;
  orderNumber: number;
  orderUrl: string;
  // Quem recebe: o cliente ou, em producer_order_paid, o contato do produtor
  greetingName: string | null;
  items: EmailItem[];
  totalCents?: number;
  producerName?: string | null;
  carrier?: string | null;
  trackingCode?: string | null;
  // Destinatário e cidade/UF, só para o produtor e a loja (o endereço completo vai na etiqueta)
  destination?: string | null;
};

export type EmailContent = { subject: string; html: string; text: string };

const STORE = "Gostodumatu";

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

export function formatCents(cents: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

// Só o primeiro nome na saudação; sem nome, uma saudação neutra
export function greeting(name: string | null): string {
  const first = name?.trim().split(/\s+/)[0];
  return first ? `Olá, ${first}!` : "Olá!";
}

export function buildOrderEmail(data: EmailData): EmailContent {
  const number = `#${data.orderNumber}`;
  const forProducer = data.kind === "producer_order_paid";
  const from = data.producerName ? ` (${data.producerName})` : "";
  const tracking = data.trackingCode
    ? `Código de rastreio${data.carrier ? ` (${data.carrier})` : ""}: ${data.trackingCode}`
    : null;

  const copy = {
    order_created: {
      subject: `Recebemos seu pedido ${number} - ${STORE}`,
      lines: [
        `Recebemos seu pedido ${number}. Ele está aguardando o pagamento.`,
        "Se você ainda não pagou, conclua na página de pagamento: os produtos ficam reservados por tempo limitado. Assim que o pagamento for confirmado, avisaremos por e-mail.",
      ],
      button: "Ver pedido",
    },
    producer_order_paid: {
      subject: `Novo pedido ${number} para preparar - ${STORE}`,
      lines: [
        `Você recebeu o pedido ${number}${from}. O pagamento já foi confirmado e você pode preparar o envio.`,
        ...(data.destination ? [`Entregar para: ${data.destination}`] : []),
      ],
      button: "Ver pedido no painel",
    },
    order_paid: {
      subject: `Pedido ${number} confirmado - ${STORE}`,
      lines: [`Recebemos o pagamento do seu pedido ${number}. Agora os produtores vão preparar o envio.`],
      button: "Acompanhar pedido",
    },
    admin_order_paid: {
      subject: `Novo pedido ${number} pago - ${STORE}`,
      lines: [
        `O pedido ${number} foi pago. Cada produtor também recebe um aviso por e-mail.`,
        ...(data.destination ? [`Entregar para: ${data.destination}`] : []),
      ],
      button: "Abrir pedidos no painel",
    },
    shipment_shipped: {
      subject: `Seu pedido ${number} foi enviado - ${STORE}`,
      lines: [`Os produtos do seu pedido ${number}${from} saíram para entrega.`, ...(tracking ? [tracking] : [])],
      button: "Acompanhar pedido",
    },
    shipment_delivered: {
      subject: `Pedido ${number} entregue - conte o que achou`,
      lines: [
        `Os produtos do seu pedido ${number}${from} foram entregues.`,
        "Sua avaliação ajuda outros clientes e os produtores. Leva menos de um minuto.",
      ],
      button: "Avaliar produtos",
    },
  }[data.kind];

  const itemLines = data.items.map((item) => `${item.quantity} × ${item.name} - ${formatCents(item.totalCents)}`);
  const total = data.totalCents !== undefined ? `${forProducer ? "Total dos seus produtos" : "Total"}: ${formatCents(data.totalCents)}` : null;

  const text = [
    greeting(data.greetingName),
    "",
    ...copy.lines,
    "",
    ...itemLines,
    ...(total ? [total] : []),
    "",
    `${copy.button}: ${data.orderUrl}`,
    "",
    `${STORE} - sabores que contam histórias`,
  ].join("\n");

  const paragraph = (line: string) => `<p style="margin:0 0 12px">${escapeHtml(line)}</p>`;
  const html = `<!doctype html>
<html lang="pt-BR"><body style="margin:0;background:#f7f5f0;font-family:Arial,Helvetica,sans-serif;color:#2b2520">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<h1 style="font-size:22px;margin:0 0 16px">${escapeHtml(STORE)}</h1>
<div style="background:#ffffff;border-radius:12px;padding:24px">
${paragraph(greeting(data.greetingName))}
${copy.lines.map(paragraph).join("\n")}
<ul style="padding-left:20px;margin:16px 0">
${itemLines.map((line) => `<li style="margin:0 0 6px">${escapeHtml(line)}</li>`).join("\n")}
</ul>
${total ? `<p style="margin:0 0 16px;font-weight:bold">${escapeHtml(total)}</p>` : ""}
<p style="margin:24px 0 0"><a href="${escapeHtml(data.orderUrl)}" style="display:inline-block;background:#f2c230;color:#2b2520;text-decoration:none;font-weight:bold;padding:14px 22px;border-radius:8px">${escapeHtml(copy.button)}</a></p>
</div>
<p style="font-size:12px;color:#6b625a;margin:16px 0 0">Você recebeu este e-mail ${data.kind === "admin_order_paid" ? "como administração da" : forProducer ? "porque vende na" : "porque fez uma compra na"} ${escapeHtml(STORE)}.</p>
</div>
</body></html>`;

  return { subject: copy.subject, html, text };
}
