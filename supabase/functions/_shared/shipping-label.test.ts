import { assertEquals, assertRejects, assertStrictEquals } from "jsr:@std/assert@1";
import { acceptsDeclaration, firstHttpsUrl, generatePaidLabel, LabelNotPaidError, type MelhorEnvioCall, payForLabel, providerReason } from "./shipping-label.ts";

const failure = { details: { message: "The given data was invalid.", errors: { orders: ["Saldo insuficiente."] } } };
// Melhor Envio falso: a compra/geração falha e a consulta devolve "order" (ou também falha)
const fake = (order: unknown, action: unknown = failure): MelhorEnvioCall => (path) => {
  if (!path.includes("/orders/")) return action === failure ? Promise.reject(failure) : Promise.resolve(action as Record<string, unknown>);
  return order === null ? Promise.reject(new Error("offline")) : Promise.resolve(order as Record<string, unknown>);
};

Deno.test("compra: resposta perdida ou etiqueta já paga conta como comprada", async () => {
  assertEquals(await payForLabel(fake({ paid_at: "2026-12-29 10:00:00" }), "x", false), { paid_at: "2026-12-29 10:00:00" });
  assertEquals(await payForLabel(fake(null, { purchase: { id: "p" } }), "x", false), { id: "p" });
});

Deno.test("compra: recusada só quando a consulta confirma que não foi paga", async () => {
  const refused = await assertRejects(() => payForLabel(fake({ paid_at: null }), "x", false), LabelNotPaidError);
  assertEquals(providerReason(refused), "Saldo insuficiente.");
  // Consulta fora do ar: resultado desconhecido, volta o erro original
  assertStrictEquals(await payForLabel(fake(null), "x", false).catch((error) => error), failure);
});

Deno.test("nova tentativa: confere antes e nunca paga sem resposta", async () => {
  const checkouts: string[] = [];
  const attempt = (lookup: () => Promise<Record<string, unknown>>) => payForLabel((path) => {
    if (path.includes("/orders/")) return lookup();
    checkouts.push(path);
    return Promise.resolve({ purchase: { id: "p" } });
  }, "x", true);
  await attempt(() => Promise.resolve({ paid_at: "2026-12-29" }));
  await assertRejects(() => attempt(() => Promise.reject(new Error("offline"))));
  assertEquals(checkouts.length, 0);
  await attempt(() => Promise.resolve({ paid_at: null }));
  await attempt(() => Promise.reject({ status: 422 }));
  assertEquals(checkouts.length, 2);
});

Deno.test("checkout que diz já paga conta como comprada, mesmo sem a consulta", async () => {
  const paid = { status: 422, details: { message: "The given data was invalid.", errors: { orders: ["Existe uma ou mais orders que já foram pagas."] } } };
  assertEquals(await payForLabel((path) => Promise.reject(path.includes("/orders/") ? { status: 422 } : paid), "x", true), { id: "x", status: "paid" });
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

Deno.test("frete que recusa declaração de conteúdo não é oferecido", () => {
  assertEquals(acceptsDeclaration("Jadlog", "79240000", "01001000"), true);
  assertEquals(acceptsDeclaration("Jadlog", "79240000", "60010000"), false); // Fortaleza/CE
  assertEquals(acceptsDeclaration("Jadlog", "79240000", "59010000"), false); // Natal/RN
  assertEquals(acceptsDeclaration("Jadlog", "79240000", "64000000"), true); // Teresina/PI
  assertEquals(acceptsDeclaration("Correios", "79240000", "60010000"), true);
  assertEquals(acceptsDeclaration("J&T Express", "79002000", "01001000"), false); // saindo de Campo Grande
  assertEquals(acceptsDeclaration("J&T Express", "79240000", "79002000"), true);
});
