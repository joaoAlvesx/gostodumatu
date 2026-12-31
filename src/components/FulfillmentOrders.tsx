import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowLeft, CheckCircle2, ExternalLink, FileText, LoaderCircle, MapPin, PackageCheck, PackageOpen, ReceiptText, RefreshCw, Tag, Truck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { shippingLabel } from "@/lib/shippingLabel";
import { formatCents, formatDateTime, jsonObject } from "@/lib/customer";

type Shipment = Database["public"]["Functions"]["list_fulfillment_shipments"]["Returns"][number];
type Item = { name: string; quantity: number };
type Status = Pick<Shipment, "status" | "shipped_at" | "delivered_at">;
type Target = Pick<Shipment, "shipment_id" | "order_number" | "producer_name" | "status">;

const date = (value: string | null) => (value ? new Date(value).toLocaleDateString("pt-BR") : "");

function statusLabel(shipment: Status) {
  if (shipment.status === "delivered") return { text: `Entregue em ${date(shipment.delivered_at)}`, variant: "default" as const };
  if (shipment.status === "shipped") return { text: `Enviado em ${date(shipment.shipped_at)}`, variant: "secondary" as const };
  if (shipment.status === "cancelled") return { text: "Cancelado", variant: "destructive" as const };
  if (shipment.status === "label_created") return { text: "Etiqueta pronta", variant: "secondary" as const };
  return { text: "A enviar", variant: "outline" as const };
}

// userId na chave: ao trocar de conta na mesma aba, a lista de outra pessoa não aparece nem por um instante
function useShipments(userId: string) {
  return useQuery({
    queryKey: ["fulfillment-shipments", userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("list_fulfillment_shipments");
      if (error) throw error;
      return data;
    },
  });
}

function useMarkShipment(userId: string, showProducer: boolean) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  async function mark(shipment: Target, next: "shipped" | "delivered") {
    setBusy(shipment.shipment_id);
    try {
      const { error } = await supabase.rpc("set_shipment_status", { target_shipment: shipment.shipment_id, next_status: next });
      if (error) throw error;
      toast({
        title: next === "delivered" ? "Pedido marcado como entregue" : "Pedido marcado como enviado",
        description: `Pedido #${shipment.order_number}${showProducer ? ` · ${shipment.producer_name}` : ""}${next === "delivered" ? ": o cliente já pode avaliar os produtos." : ""}`,
      });
    } catch {
      toast({ title: "Não foi possível atualizar o pedido", description: "Ele pode ter sido alterado por outra pessoa. A lista foi atualizada.", variant: "destructive" });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["fulfillment-shipments", userId] });
      setBusy(null);
    }
  }

  return { busy, mark };
}

function ShipmentActions({ shipment, showProducer, busy, mark }: { shipment: Target; showProducer: boolean } & ReturnType<typeof useMarkShipment>) {
  if (shipment.status === "delivered" || shipment.status === "cancelled") return null;
  const working = busy === shipment.shipment_id;
  return (
    <div className="flex flex-wrap gap-2">
      {shipment.status !== "shipped" && (
        <Button variant="outline" className="min-h-11" disabled={busy !== null} onClick={() => mark(shipment, "shipped")}>
          {working ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Truck className="h-4 w-4" />} Marcar como enviado
        </Button>
      )}
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button className="min-h-11" disabled={busy !== null}>
            {working ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <PackageCheck className="h-4 w-4" />} Marcar como entregue
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Confirmar entrega do pedido #{shipment.order_number}{showProducer ? ` (${shipment.producer_name})` : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Marque só depois que o cliente recebeu. Isso não pode ser desfeito pelo painel e libera a avaliação dos produtos.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Cancelar</AlertDialogCancel>
            <AlertDialogAction className={`${buttonVariants()} min-h-11`} onClick={() => mark(shipment, "delivered")}>
              <CheckCircle2 className="h-4 w-4" /> Confirmar entrega
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export default function FulfillmentOrders({ userId, showProducer }: { userId: string; showProducer: boolean }) {
  const query = useShipments(userId);
  const { busy, mark } = useMarkShipment(userId, showProducer);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-artisan">Pedidos pagos</CardTitle>
        <CardDescription>Marque quando despachar e quando o cliente receber. Após a entrega, o cliente pode avaliar os produtos.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {query.isPending && <p role="status" className="text-sm text-muted-foreground">Carregando pedidos...</p>}
        {query.isError && (
          <div role="alert" className="space-y-2">
            <p>Não foi possível carregar os pedidos.</p>
            <Button variant="outline" className="min-h-11" onClick={() => query.refetch()}>Tentar novamente</Button>
          </div>
        )}
        {!query.isError && query.data?.length === 0 && <p className="text-sm text-muted-foreground">Nenhum pedido pago ainda.</p>}
        {!query.isError && query.data?.map((shipment) => {
          const status = statusLabel(shipment);
          const items = (Array.isArray(shipment.items) ? shipment.items : []) as Item[];
          return (
            <article key={shipment.shipment_id} className="space-y-3 rounded-lg border border-border p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-semibold"><Link className="hover:underline" to={`/admin?pedido=${shipment.shipment_id}`}>Pedido #{shipment.order_number}</Link></h3>
                  <p className="text-sm text-muted-foreground">
                    {shipment.paid_at ? `Pago em ${date(shipment.paid_at)}` : "Pago"}{showProducer ? ` · ${shipment.producer_name}` : ""}
                  </p>
                </div>
                <Badge variant={status.variant}>{status.text}</Badge>
              </div>
              <ul className="text-sm">
                {items.map((item, index) => <li key={index}>{item.quantity} × {item.name}</li>)}
              </ul>
              <p className="text-sm text-muted-foreground">Para: {shipment.recipient_name || "Cliente"} · {shipment.destination}</p>
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="secondary" className="min-h-11">
                  <Link to={`/admin?pedido=${shipment.shipment_id}`} aria-label={`Ver pedido #${shipment.order_number}`}><ReceiptText className="h-4 w-4" /> Ver pedido</Link>
                </Button>
                <ShipmentActions shipment={shipment} showProducer={showProducer} busy={busy} mark={mark} />
              </div>
            </article>
          );
        })}
      </CardContent>
    </Card>
  );
}

type LabelShipment = Pick<Database["public"]["Tables"]["shipments"]["Row"], "status" | "label_url" | "external_shipment_id" | "shipping_amount_cents">;

// Comprar e atualizar rastreio: super admin (saldo da loja). Etiqueta e declaração prontas: também o produtor.
function LabelActions({ shipmentId, orderNumber, shipment, userId, isSuperAdmin }: {
  shipmentId: string; orderNumber: number; shipment: LabelShipment; userId: string; isSuperAdmin: boolean;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function run(action: "label" | "track" | "dace", success?: string) {
    // Aberta já no clique: depois da espera, o navegador bloquearia a aba nova
    const tab = action === "dace" ? window.open("", "_blank") : null;
    setBusy(true);
    try {
      const { url } = await shippingLabel(action, shipmentId);
      if (tab && url) {
        tab.opener = null;
        tab.location.href = url;
      }
      if (success) toast({ title: success });
    } catch (error) {
      tab?.close();
      toast({ title: "Não foi possível concluir", description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["fulfillment-shipments", userId] });
      setBusy(false);
    }
  }

  const icon = (Icon: typeof Tag) => (busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />);
  if (!shipment.label_url?.startsWith("https://")) {
    if (["shipped", "delivered", "cancelled"].includes(shipment.status)) return null;
    if (!isSuperAdmin) return <p className="text-sm text-muted-foreground">A etiqueta aparecerá aqui quando a Gostodumatu liberar.</p>;
    // Já existe no Melhor Envio, mas parou no meio: continua de onde parou, sem comprar outra
    if (shipment.external_shipment_id) {
      return (
        <div className="space-y-2 pt-2">
          <p className="text-sm">A etiqueta foi iniciada, mas não ficou pronta.</p>
          <Button className="min-h-11" disabled={busy} onClick={() => run("label", "Etiqueta pronta")}>{icon(Tag)} Continuar etiqueta</Button>
        </div>
      );
    }
    return (
      <AlertDialog>
        <AlertDialogTrigger asChild><Button className="mt-2 min-h-11" disabled={busy}>{icon(Tag)} Comprar etiqueta</Button></AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Comprar a etiqueta do pedido #{orderNumber}?</AlertDialogTitle>
            <AlertDialogDescription>
              O valor sai do saldo do Melhor Envio. O cliente pagou {formatCents(shipment.shipping_amount_cents)} de frete; o preço cobrado pode ter mudado desde a compra. O envio vai com declaração de conteúdo, sem nota fiscal.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Cancelar</AlertDialogCancel>
            <AlertDialogAction className={`${buttonVariants()} min-h-11`} onClick={() => run("label", "Etiqueta pronta")}>Comprar etiqueta</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  return (
    <div className="space-y-2 pt-2">
      <p className="text-sm text-muted-foreground">Imprima os dois: a etiqueta vai colada no pacote e a declaração acompanha o envio.</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" className="min-h-11"><a href={shipment.label_url} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4" /> Abrir etiqueta</a></Button>
        <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => run("dace")}>{icon(FileText)} Declaração de conteúdo</Button>
        {isSuperAdmin && <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => run("track", "Rastreio atualizado")}>{icon(RefreshCw)} Atualizar rastreio</Button>}
      </div>
    </div>
  );
}

// Tela do pedido (/admin?pedido=<remessa>). A RLS só entrega ao produtor a remessa paga e os itens dele.
export function FulfillmentOrderDetail({ shipmentId, userId, showProducer }: { shipmentId: string; userId: string; showProducer: boolean }) {
  // Número, data e produtor vêm da lista: o produtor não lê a tabela de pedidos
  const list = useShipments(userId);
  const { busy, mark } = useMarkShipment(userId, showProducer);
  const query = useQuery({
    queryKey: ["fulfillment-shipments", userId, shipmentId],
    queryFn: async () => {
      const { data: shipment, error } = await supabase.from("shipments")
        .select("order_id, producer_id, status, shipped_at, delivered_at, destination_address_snapshot, shipping_amount_cents, carrier, service_name, tracking_code, label_url, external_shipment_id")
        .eq("id", shipmentId).maybeSingle();
      if (error) throw error;
      if (!shipment) return null;
      const { data: items, error: itemsError } = await supabase.from("order_items")
        .select("id, product_name, product_snapshot, quantity, unit_price_cents")
        .eq("order_id", shipment.order_id).eq("producer_id", shipment.producer_id).order("created_at").order("id");
      if (itemsError) throw itemsError;
      return { shipment, items };
    },
  });
  useEffect(() => { window.scrollTo(0, 0); }, [shipmentId]);

  const back = (
    <Button asChild variant="ghost" className="-ml-4 min-h-11"><Link to="/admin?aba=orders"><ArrowLeft className="h-4 w-4" /> Voltar aos pedidos</Link></Button>
  );
  if (query.isPending || list.isPending) return <div>{back}<p role="status" className="py-12 text-muted-foreground">Carregando pedido...</p></div>;
  if (query.isError || list.isError) {
    return (
      <div>
        {back}
        <div role="alert" className="space-y-2 py-12">
          <p>Não foi possível carregar o pedido.</p>
          <Button variant="outline" className="min-h-11" onClick={() => { void query.refetch(); void list.refetch(); }}>Tentar novamente</Button>
        </div>
      </div>
    );
  }
  // Fora da lista: não é da pessoa, deixou de estar pago ou passou dos 200 mais recentes
  const summary = list.data.find((row) => row.shipment_id === shipmentId);
  if (!query.data || !summary) return <div>{back}<p className="py-12">Pedido não encontrado entre os seus pedidos pagos.</p></div>;

  const { shipment, items } = query.data;
  const status = statusLabel(shipment);
  const address = jsonObject(shipment.destination_address_snapshot);
  const phone = address.recipient_phone ? String(address.recipient_phone) : "";
  const units = items.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = items.reduce((sum, item) => sum + item.unit_price_cents * item.quantity, 0);

  return (
    <div className="space-y-6">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-artisan text-3xl font-bold md:text-4xl">Pedido #{summary.order_number}</h2>
          <p className="text-muted-foreground">
            {summary.paid_at ? `Pago em ${formatDateTime(summary.paid_at)}` : "Pago"}{showProducer ? ` · ${summary.producer_name}` : ""}
          </p>
        </div>
        <Badge variant={status.variant} className="px-3 py-1 text-sm">{status.text}</Badge>
      </div>
      <div className="flex flex-wrap gap-2">
        <ShipmentActions shipment={{ ...summary, status: shipment.status }} showProducer={showProducer} busy={busy} mark={mark} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="font-artisan">Produtos</CardTitle>
            <CardDescription>{units} {units === 1 ? "unidade" : "unidades"} para separar</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border">
              {items.map((item) => {
                const product = jsonObject(item.product_snapshot);
                const image = Array.isArray(product.image) && typeof product.image[0] === "string" ? product.image[0] : null;
                return (
                  <li key={item.id} className="flex flex-col gap-4 py-6 first:pt-0 last:pb-0 sm:flex-row">
                    {image
                      ? <img src={image} alt="" className="aspect-square w-full rounded-lg bg-muted object-cover sm:w-48" />
                      : <div className="flex aspect-square w-full items-center justify-center rounded-lg bg-muted sm:w-48"><PackageOpen className="h-10 w-10 text-muted-foreground" /></div>}
                    <div className="min-w-0 flex-1 space-y-2">
                      {product.category && <Badge variant="secondary">{String(product.category)}</Badge>}
                      <h3 className="break-words font-artisan text-xl font-semibold">{item.product_name}</h3>
                      <p className="text-lg font-semibold">Quantidade: {item.quantity}</p>
                      <p className="text-muted-foreground">{formatCents(item.unit_price_cents)} cada · <span className="font-medium text-foreground">{formatCents(item.unit_price_cents * item.quantity)}</span></p>
                      {product.weight_grams && (
                        <p className="text-sm text-muted-foreground">Embalado: {String(product.weight_grams)} g · {String(product.height_cm)} × {String(product.width_cm)} × {String(product.length_cm)} cm (A × L × C)</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            <dl className="mt-6 space-y-2 border-t border-border pt-4">
              <div className="flex justify-between gap-4 text-lg font-semibold"><dt>Total dos produtos</dt><dd>{formatCents(subtotal)}</dd></div>
              <div className="flex justify-between gap-4 text-sm text-muted-foreground"><dt>Frete pago pelo cliente</dt><dd>{formatCents(shipment.shipping_amount_cents)}</dd></div>
            </dl>
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2 font-artisan"><MapPin className="h-5 w-5 text-primary-text" /> Entregar para</CardTitle></CardHeader>
            <CardContent className="space-y-1 break-words">
              <p className="font-semibold">{String(address.recipient_name ?? "Cliente")}</p>
              {address.street ? (
                <>
                  <p>{String(address.street)}, {String(address.number ?? "s/n")}{address.complement ? ` - ${String(address.complement)}` : ""}</p>
                  <p>{String(address.neighborhood ?? "")}</p>
                  <p>{String(address.city ?? "")}/{String(address.state ?? "")}</p>
                  <p>CEP {String(address.postal_code ?? "").replace(/^(\d{5})(\d{3})$/, "$1-$2")}</p>
                </>
              ) : (
                <>
                  <p>{String(address.city ?? "")}/{String(address.state ?? "")}</p>
                  <p className="text-sm text-muted-foreground">Endereço completo removido após o prazo de retenção.</p>
                </>
              )}
              {phone && <p>Telefone: <a className="underline" href={`tel:${phone}`}>{phone.replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3")}</a></p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2 font-artisan"><Truck className="h-5 w-5 text-primary-text" /> Envio</CardTitle></CardHeader>
            <CardContent className="space-y-1">
              <p>{[shipment.carrier, shipment.service_name].filter(Boolean).join(" · ") || "Transportadora não informada"}</p>
              <p className="break-all">Rastreio: {shipment.tracking_code || "ainda não disponível"}</p>
              <LabelActions shipmentId={shipmentId} orderNumber={summary.order_number} shipment={shipment} userId={userId} isSuperAdmin={showProducer} />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
