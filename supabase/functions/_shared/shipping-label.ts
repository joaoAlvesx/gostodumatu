// Compra e geração da etiqueta no Melhor Envio, seguras para repetir. Sem banco: testado em shipping-label.test.ts.

type Payload = Record<string, unknown>;
export type MelhorEnvioCall = (path: string, init?: { method?: string; body?: unknown }) => Promise<Payload>;

// O Melhor Envio confirmou que a etiqueta não foi paga (ex.: saldo insuficiente): nada foi gasto
export class LabelNotPaidError extends Error {
  constructor(public readonly reason: unknown) {
    super("LABEL_NOT_PAID");
  }
}

// A resposta da compra pode se perder depois do débito, e repetir dá "já foi paga": na dúvida, consulta a etiqueta.
// Se nem a consulta responder, devolve o erro original (resultado desconhecido).
// retry: uma tentativa anterior pode ter pago. Confere antes e, sem resposta do Melhor Envio, não tenta pagar.
export async function payForLabel(call: MelhorEnvioCall, externalId: string, retry: boolean): Promise<unknown> {
  if (retry) {
    const order = await call(`/api/v2/me/orders/${externalId}`).catch((error) => {
      // 4xx (chega como 422): ainda não consta como envio pago. O próprio checkout recusa etiqueta já paga.
      if ((error as { status?: number }).status === 422) return null;
      throw error;
    });
    if (order?.paid_at) return order;
  }
  try {
    const response = await call("/api/v2/me/shipment/checkout", { method: "POST", body: { orders: [externalId] } });
    return response?.purchase ?? response;
  } catch (error) {
    // "Existe uma ou mais orders que já foram pagas."
    if (/já (foi|foram) pag[ao]s?/i.test(providerReason(error))) return { id: externalId, status: "paid" };
    const order = await call(`/api/v2/me/orders/${externalId}`).catch(() => { throw error; });
    if (order?.paid_at) return order;
    throw new LabelNotPaidError(error);
  }
}

// A geração responde 200 com status false quando falha; repetir uma já gerada também falha
export async function generatePaidLabel(call: MelhorEnvioCall, externalId: string): Promise<unknown> {
  let failure: unknown;
  try {
    const response = await call("/api/v2/me/shipment/generate", { method: "POST", body: { orders: [externalId] } });
    const result = (response?.[externalId] ?? response) as Payload;
    if (result?.status !== false) return result;
    failure = { details: { message: result.message } };
  } catch (error) {
    failure = error;
  }
  const order = await call(`/api/v2/me/orders/${externalId}`).catch(() => { throw failure; });
  if (order?.generated_at) return order;
  throw failure;
}

// Motivo informado pelo Melhor Envio (saldo, documento, CEP...), só para o super admin
export function providerReason(error: unknown): string {
  const source = error instanceof LabelNotPaidError ? error.reason : error;
  const details = (source as { details?: { message?: unknown; error?: unknown; errors?: unknown } } | null)?.details;
  if (!details || typeof details !== "object") return "";
  const listed = details.errors && typeof details.errors === "object" ? Object.values(details.errors).flat() : [];
  const messages = listed.length ? listed : [details.message ?? details.error];
  return messages.filter((message) => typeof message === "string").join(" ").slice(0, 300);
}

// A DACE vem como texto puro ou como { pdf: "https://..." }
export function firstHttpsUrl(value: unknown): string | null {
  const candidates = typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value) : [];
  return candidates.find((item): item is string => typeof item === "string" && item.startsWith("https://")) ?? null;
}

// Transportadoras privadas recusam envio só com declaração de conteúdo em alguns lugares; os Correios aceitam.
// Tabela em docs.melhorenvio.com.br/reference/inserir-fretes-no-carrinho (consultada em 2026-12-31).
// O Melhor Envio chama a J&T de "JeT".
// shortcut: só as regras que atingem origem em MS (CE e RN nas duas pontas, J&T saindo de Campo Grande);
// rever ao cadastrar produtor de outro estado ou ao passar a enviar com nota fiscal.
export function acceptsDeclaration(carrier: string, originPostalCode: string, destinationPostalCode: string): boolean {
  if (/correios/i.test(carrier)) return true;
  const ceOrRn = /^(59|6[0-3])/;
  if (ceOrRn.test(originPostalCode) || ceOrRn.test(destinationPostalCode)) return false;
  return !(/j&t|jet/i.test(carrier) && /^79(0|1[0-2])/.test(originPostalCode));
}
