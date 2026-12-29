import { assertEquals, assertRejects, assertStrictEquals } from "jsr:@std/assert@1";
import { firstHttpsUrl, generatePaidLabel, LabelNotPaidError, type MelhorEnvioCall, payForLabel, providerReason } from "./shipping-label.ts";

const failure = { details: { message: "The given data was invalid.", errors: { orders: ["Saldo insuficiente."] } } };
// Melhor Envio falso: a compra/geração falha e a consulta devolve "order" (ou também falha)
const fake = (order: unknown, action: unknown = failure): MelhorEnvioCall => (path) => {
  if (!path.includes("/orders/")) return action === failure ? Promise.reject(failure) : Promise.resolve(action as Record<string, unknown>);
  return order === null ? Promise.reject(new Error("offline")) : Promise.resolve(order as Record<string, unknown>);
};

Deno.test("compra: resposta perdida ou etiqueta já paga conta como comprada", async () => {
  assertEquals(await payForLabel(fake({ paid_at: "2026-12-29 10:00:00" }), "x"), { paid_at: "2026-12-29 10:00:00" });
  assertEquals(await payForLabel(fake(null, { purchase: { id: "p" } }), "x"), { id: "p" });
});

Deno.test("compra: recusada só quando a consulta confirma que não foi paga", async () => {
  const refused = await assertRejects(() => payForLabel(fake({ paid_at: null }), "x"), LabelNotPaidError);
  assertEquals(providerReason(refused), "Saldo insuficiente.");
  // Consulta fora do ar: resultado desconhecido, volta o erro original
  assertStrictEquals(await payForLabel(fake(null), "x").catch((error) => error), failure);
});

Deno.test("geração: status false é falha, a não ser que já esteja gerada", async () => {
  const refused = { x: { status: false, message: "Ainda processando" } };
  assertEquals(providerReason(await generatePaidLabel(fake({ generated_at: null }, refused), "x").catch((error) => error)), "Ainda processando");
  assertEquals(await generatePaidLabel(fake({ generated_at: "2026-12-29" }, refused), "x"), { generated_at: "2026-12-29" });
  assertEquals(await generatePaidLabel(fake(null, { x: { status: true } }), "x"), { status: true });
});

Deno.test("link da DACE em qualquer formato, só https", () => {
  assertEquals(firstHttpsUrl("https://a/b.pdf"), "https://a/b.pdf");
  assertEquals(firstHttpsUrl({ pdf: "https://a/b.pdf" }), "https://a/b.pdf");
  assertEquals(firstHttpsUrl({ pdf: "javascript:alert(1)" }), null);
});
