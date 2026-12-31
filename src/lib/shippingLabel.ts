import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

// label: compra (ou continua) a etiqueta com o saldo do Melhor Envio. track: atualiza o rastreio. dace: link da declaração.
export async function shippingLabel(action: "label" | "track" | "dace", shipmentId: string): Promise<{ url?: string }> {
  const { data, error } = await supabase.functions.invoke<{ url?: string }>("fulfillment-worker", { body: { action, shipmentId } });
  if (!error && data) return data;
  const payload = error instanceof FunctionsHttpError ? await error.context.json().catch(() => null) : null;
  throw new Error(payload?.error?.message || "Não foi possível falar com o Melhor Envio. Atualize a página antes de tentar de novo.");
}
