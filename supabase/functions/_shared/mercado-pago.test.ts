// deno test --allow-env supabase/functions/_shared/mercado-pago.test.ts
import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { challengeUrl as browserChallengeUrl, paymentPageUrl as browserPaymentPageUrl } from "../../../src/lib/paymentUrl.ts";
import { challengeUrl, paymentPageUrl, isLocalSupabase, mercadoPagoAmountCents, mercadoPagoConfig, mercadoPagoFailureCode } from "./mercado-pago.ts";

function withEnv(values: Record<string, string>, run: () => void) {
  const keys = ["SUPABASE_URL", "MERCADOPAGO_MOCK", "MERCADOPAGO_ENV", "MERCADOPAGO_ACCESS_TOKEN", "MERCADOPAGO_PUBLIC_KEY", "MERCADOPAGO_WEBHOOK_SECRET"];
  const previous = Object.fromEntries(keys.map((key) => [key, Deno.env.get(key)]));
  keys.forEach((key) => Deno.env.delete(key));
  Object.entries(values).forEach(([key, value]) => Deno.env.set(key, value));
  try {
    run();
  } finally {
    keys.forEach((key) => previous[key] === undefined ? Deno.env.delete(key) : Deno.env.set(key, previous[key]!));
  }
}

const hosted = "https://abcdefghijklmnopqrst.supabase.co";
const credentials = { MERCADOPAGO_PUBLIC_KEY: "TEST-public", MERCADOPAGO_WEBHOOK_SECRET: "secret" };

Deno.test("só o Supabase local conta como local", () => {
  assertEquals(isLocalSupabase("http://kong:8000"), true);
  assertEquals(isLocalSupabase("http://127.0.0.1:54321"), true);
  assertEquals(isLocalSupabase(hosted), false);
  assertEquals(isLocalSupabase("https://kong.evil.example"), false);
  assertEquals(isLocalSupabase(""), false);
});

Deno.test("mock é recusado num projeto hospedado", () => {
  withEnv({ SUPABASE_URL: hosted, MERCADOPAGO_MOCK: "true", MERCADOPAGO_WEBHOOK_SECRET: "secret" }, () => {
    assertThrows(() => mercadoPagoConfig(), Error, "simulado");
  });
});

Deno.test("mock funciona no Supabase local", () => {
  withEnv({ SUPABASE_URL: "http://kong:8000", MERCADOPAGO_MOCK: "true", MERCADOPAGO_WEBHOOK_SECRET: "secret" }, () => {
    assertEquals(mercadoPagoConfig().mock, true);
  });
});

Deno.test("segredo do webhook é obrigatório mesmo no mock", () => {
  withEnv({ SUPABASE_URL: "http://kong:8000", MERCADOPAGO_MOCK: "true" }, () => {
    assertThrows(() => mercadoPagoConfig(), Error, "MERCADOPAGO_WEBHOOK_SECRET");
  });
});

Deno.test("modo test aceita TEST- e APP_USR- (usuário de teste); production recusa TEST-", () => {
  withEnv({ SUPABASE_URL: hosted, MERCADOPAGO_ENV: "test", MERCADOPAGO_ACCESS_TOKEN: "TEST-123", ...credentials }, () => {
    assertEquals(mercadoPagoConfig().environment, "test");
  });
  withEnv({ SUPABASE_URL: hosted, MERCADOPAGO_ENV: "test", MERCADOPAGO_ACCESS_TOKEN: "APP_USR-123", ...credentials }, () => {
    assertEquals(mercadoPagoConfig().environment, "test");
  });
  withEnv({ SUPABASE_URL: hosted, MERCADOPAGO_ENV: "production", MERCADOPAGO_ACCESS_TOKEN: "TEST-123", ...credentials }, () => {
    assertThrows(() => mercadoPagoConfig(), Error, "não combinam");
  });
  withEnv({ SUPABASE_URL: hosted, MERCADOPAGO_ENV: "production", MERCADOPAGO_ACCESS_TOKEN: "APP_USR-123", ...credentials }, () => {
    assertEquals(mercadoPagoConfig().environment, "production");
  });
});

Deno.test("valor só conta quando total do pedido e do pagamento batem", () => {
  const order = (total: string, paid: string) => ({ total_amount: total, transactions: { payments: [{ amount: paid }] } });
  assertEquals(mercadoPagoAmountCents(order("113.10", "113.10")), 11310);
  assertEquals(mercadoPagoAmountCents(order("113.10", "50.00")), null);
  assertEquals(mercadoPagoAmountCents({ total_amount: "113.10" }), null);
});

Deno.test("instruções Pix exigem HTTPS e domínio de pagamento no front e na função", () => {
  for (const validate of [paymentPageUrl, browserPaymentPageUrl]) {
    for (const url of ["https://mercadopago.com.br/pix", "https://pago.mercadopago.com/3ds"]) {
      assertEquals(validate(url), url);
    }
    assertEquals(validate("https://mercadopago.com.br.evil.com/pix"), null);
    assertEquals(validate("http://mercadopago.com.br/pix"), null);
  }
});

Deno.test("desafio 3DS aceita o ACS do banco via HTTPS sem credenciais", () => {
  for (const validate of [challengeUrl, browserChallengeUrl]) {
    const acs = "https://acs.banco-exemplo.com.br/desafio";
    assertEquals(validate(acs), acs);
    assertEquals(validate("http://acs.banco-exemplo.com.br/desafio"), null);
    assertEquals(validate("https://user:pass@acs.banco-exemplo.com.br/desafio"), null);
  }
});

Deno.test("recusa 402 da API de Orders guarda o motivo, nunca texto livre", () => {
  const errors = [{ code: "failed", message: "The following transactions failed", details: ["PAY01ABC: rejected_by_issuer"] }];
  assertEquals(mercadoPagoFailureCode({ errors, data: { transactions: { payments: [{ status_detail: "high_risk" }] } } }, 402), "HTTP_402_high_risk");
  assertEquals(mercadoPagoFailureCode({ errors }, 402), "HTTP_402_rejected_by_issuer");
  assertEquals(mercadoPagoFailureCode({ errors: [{ code: "failed", details: ["fulano@example.com recusado"] }] }, 402), "HTTP_402_failed");
  assertEquals(mercadoPagoFailureCode({ code: "invalid_credentials" }, 401), "invalid_credentials");
  assertEquals(mercadoPagoFailureCode({}, 500), "HTTP_500");
});
