import ProductReviews from "@/components/ProductReviews";
import FulfillmentOrders, { FulfillmentOrderDetail } from "@/components/FulfillmentOrders";
import TurnstileWidget, { type TurnstileHandle } from "@/components/TurnstileWidget";
import { CAPTCHA_ERROR, isCaptchaError } from "@/lib/turnstile";
import { passwordProblem } from "@/lib/password";
import { logAccountAccess } from "@/lib/accessLog";
import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { Link } from "react-router-dom";
import AdminAttention from "@/components/AdminAttention";
import ProducerProfileForm from "@/components/ProducerProfileForm";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { melhorEnvioAttention } from "@/lib/melhorEnvioAttention";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ArrowLeft, ClipboardList, LoaderCircle, Plus, Trash2, Pencil, X, LogOut, Store, Package, UserCheck, KeyRound, Truck, PlugZap, RefreshCw, ExternalLink, AlertTriangle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { loadProducts, saveProducts, formatPrice, deleteProductFromDatabase, supabase, type Product, type ProductCheckoutStatus } from "@/lib/products";
import { loadProducers, createProducerWithAccount, loadProducerByUserId, saveProducer, deleteProducer, type Producer } from "@/lib/producers";
import {
  emptyFulfillmentProfile,
  loadFulfillmentProfile,
  saveFulfillmentProfile,
  type FulfillmentProfile,
} from "@/lib/fulfillment";
import { useToast } from "@/hooks/use-toast";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { useUrlParam } from "@/hooks/useUrlParam";
import { currentUserHasRole } from "@/lib/auth";
import {
  beginMelhorEnvioAuthorization,
  loadMelhorEnvioStatus,
  refreshMelhorEnvioAuthorization,
  type MelhorEnvioConnectionStatus,
} from "@/lib/melhorEnvio";
import {
  cleanupCatalogImages,
  uploadProducerImage,
  uploadProductImages,
  validateImageFile,
  type PendingImage,
} from "@/lib/storage";



const emptyProductForm = {
  id: "",
  name: "",
  price: "",
  originalPrice: "",
  image: [] as string[],
  category: "",
  description: "",
  isNew: false,
  producerId: "",
  stockQuantity: "0",
  weightGrams: "",
  heightCm: "",
  widthCm: "",
  lengthCm: "",
  checkoutStatus: "draft" as ProductCheckoutStatus,
};

const emptyProducerCreateForm = {
  name: "",
  email: "",
  password: "",
  location: "",
  bio: "",
};


const Admin = () => {
  useDocumentTitle("Painel");
  const { toast } = useToast();
  const [tab, setTab] = useUrlParam("aba");
  const [openOrder] = useUrlParam("pedido");
  
  // Estados de Sessão / Usuário Logado
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [currentProducer, setCurrentProducer] = useState<Producer | null>(null);
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [hasPanelAccess, setHasPanelAccess] = useState(false);
  
  // Login Form
  const [loggingIn, setLoggingIn] = useState(false);
  const widget = useRef<TurnstileHandle>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");

  // Dados do Banco
  const [products, setProducts] = useState<Product[]>([]);
  const [producers, setProducers] = useState<Producer[]>([]);

  // Forms
  const [productForm, setProductForm] = useState(emptyProductForm);
  const [producerForm, setProducerForm] = useState(emptyProducerCreateForm);
  const [savingProduct, setSavingProduct] = useState(false);
  const [creatingProducer, setCreatingProducer] = useState(false);
  // session: cada abertura do painel é uma edição distinta (um salvamento antigo não fecha a reabertura)
  const [editingProducer, setEditingProducer] = useState<{ producer: Producer; session: number } | null>(null);
  const editSession = useRef(0);
  const [deletingProducerId, setDeletingProducerId] = useState<string | null>(null);
  const editTrigger = useRef<HTMLButtonElement | null>(null);
  const [pendingProductImages, setPendingProductImages] = useState<PendingImage[]>([]);
  const [originalProductImages, setOriginalProductImages] = useState<string[]>([]);
  const [producerCreateImage, setProducerCreateImage] = useState<File | null>(null);
  const [selectedFulfillmentProducerId, setSelectedFulfillmentProducerId] = useState("");
  const [fulfillmentForm, setFulfillmentForm] = useState<FulfillmentProfile | null>(null);
  const [melhorEnvioStatus, setMelhorEnvioStatus] = useState<MelhorEnvioConnectionStatus | null>(null);
  const [melhorEnvioLoading, setMelhorEnvioLoading] = useState(false);
  const [melhorEnvioFailed, setMelhorEnvioFailed] = useState(false);
  
  const [editingProductId, setEditingProductId] = useState<string | null>(null);

  // Só a recarga mais recente aplica o resultado: uma antiga que termine depois não traz de volta um produtor excluído
  const fetchRequest = useRef(0);
  const fetchData = useCallback(async (userId: string, isSuper: boolean) => {
    const request = ++fetchRequest.current;
    const latest = () => request === fetchRequest.current;
    if (isSuper) {
      const [allProducts, allProducers] = await Promise.all([
        loadProducts(),
        loadProducers(),
      ]);
      if (!latest()) return;
      setProducts(allProducts);
      setProducers(allProducers);
    } else {
      setProducers([]);
      const myStore = await loadProducerByUserId(userId);
      if (myStore) {
        const myProducts = await loadProducts(myStore.id);
        if (latest()) setProducts(myProducts);
      } else if (latest()) {
        setProducts([]);
      }
    }
  }, []);

  // Seleção que não está mais na lista (produtor excluído) cai para o primeiro restante
  const fulfillmentProducerId = isSuperAdmin
    ? (producers.some((p) => p.id === selectedFulfillmentProducerId) ? selectedFulfillmentProducerId : producers[0]?.id)
    : currentProducer?.id;
  // O formulário só vale para o produtor em foco; enquanto o de outro carrega, não aparece nem é enviado
  // nem enquanto esse produtor está sendo excluído
  const activeFulfillmentForm = fulfillmentForm?.producerId === fulfillmentProducerId && fulfillmentProducerId !== deletingProducerId
    ? fulfillmentForm
    : null;

  useEffect(() => {
    const producerId = fulfillmentProducerId;

    if (!producerId) {
      setFulfillmentForm(null);
      return;
    }

    if (isSuperAdmin && producerId !== selectedFulfillmentProducerId) {
      setSelectedFulfillmentProducerId(producerId);
    }

    let cancelled = false;
    loadFulfillmentProfile(producerId)
      .then((profile) => {
        if (!cancelled) setFulfillmentForm(profile ?? emptyFulfillmentProfile(producerId));
      })
      .catch((error) => {
        console.error("Não foi possível carregar os dados de expedição.");
        if (!cancelled) setFulfillmentForm(emptyFulfillmentProfile(producerId));
      });

    return () => {
      cancelled = true;
    };
  }, [fulfillmentProducerId, isSuperAdmin, selectedFulfillmentProducerId]);

  const reloadMelhorEnvioStatus = useCallback(async () => {
    setMelhorEnvioLoading(true);
    try {
      setMelhorEnvioStatus(await loadMelhorEnvioStatus());
      setMelhorEnvioFailed(false);
    } catch (error) {
      setMelhorEnvioFailed(true);
      toast({
        title: "Integração do Melhor Envio indisponível",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    } finally {
      setMelhorEnvioLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!isSuperAdmin) {
      setMelhorEnvioStatus(null);
      return;
    }
    void reloadMelhorEnvioStatus();

    const query = new URLSearchParams(window.location.search);
    const result = query.get("melhor_envio");
    if (result) {
      toast({
        title: result === "connected" ? "Melhor Envio conectado" : "Autorização não concluída",
        description: result === "connected"
          ? "Access Token e Refresh Token foram guardados no Vault."
          : `Código: ${query.get("code") ?? "AUTHORIZATION_ERROR"}`,
        variant: result === "connected" ? "default" : "destructive",
      });
      query.delete("melhor_envio");
      query.delete("code");
      const nextUrl = `${window.location.pathname}${query.size ? `?${query}` : ""}${window.location.hash}`;
      window.history.replaceState({}, "", nextUrl);
    }
  }, [isSuperAdmin, reloadMelhorEnvioStatus, toast]);

  const handleMelhorEnvioAuthorize = async () => {
    setMelhorEnvioLoading(true);
    try {
      const authorization = await beginMelhorEnvioAuthorization();
      window.location.assign(authorization.authorizationUrl);
    } catch (error) {
      setMelhorEnvioLoading(false);
      toast({
        title: "Não foi possível iniciar a autorização",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    }
  };

  const handleMelhorEnvioRefresh = async () => {
    setMelhorEnvioLoading(true);
    try {
      setMelhorEnvioStatus(await refreshMelhorEnvioAuthorization());
      setMelhorEnvioFailed(false);
      toast({ title: "Token do Melhor Envio renovado" });
    } catch (error) {
      toast({
        title: "Não foi possível renovar o token",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    } finally {
      setMelhorEnvioLoading(false);
    }
  };

  // Verifica a sessão atual no Supabase Auth
  const checkSession = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user) {
      let isSuper = false;
      let isProducer = false;
      try {
        [isSuper, isProducer] = await Promise.all([currentUserHasRole("super_admin"), currentUserHasRole("producer")]);
      } catch (error) {
        console.error("Não foi possível consultar o papel protegido do usuário.");
      }

      // Papéis antes do usuário: evita mostrar o aviso de acesso por um instante a quem é produtor.
      setIsSuperAdmin(isSuper);
      setHasPanelAccess(isSuper || isProducer);
      setCurrentUser(session.user);
      if (!isSuper && !isProducer) return;
      logAccountAccess("admin_access", session.access_token);

      if (!isSuper) {
        const myStore = await loadProducerByUserId(session.user.id);
        setCurrentProducer(myStore);
      }
      fetchData(session.user.id, isSuper);
    } else {
      setCurrentUser(null);
      setCurrentProducer(null);
      setIsSuperAdmin(false);
      setHasPanelAccess(false);
      setProducts([]);
      setProducers([]);
    }
  }, [fetchData]);

  useEffect(() => {
    checkSession();

    const { data: authListener } = supabase.auth.onAuthStateChange(() => {
      checkSession();
    });

    return () => authListener.subscription.unsubscribe();
  }, [checkSession]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!captchaToken || loggingIn) return;
    setLoggingIn(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password, options: { captchaToken } });
      if (error) throw error;
      toast({ title: "Bem-vindo de volta!" });
      checkSession();
    } catch (error) {
      toast({ title: "Erro ao entrar", description: isCaptchaError(error) ? CAPTCHA_ERROR : "Verifique o e-mail e a senha digitados.", variant: "destructive" });
    } finally {
      widget.current?.reset();
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    setCurrentUser(null);
    setCurrentProducer(null);
    setProducts([]);
    setProducers([]);
    setSelectedFulfillmentProducerId("");
    setFulfillmentForm(null);
    setEmail("");
    setPassword("");
    toast({ title: "Sessão encerrada" });
  };

  // --- LÓGICA DE PRODUTOS ---
  const resetProductForm = () => {
    pendingProductImages.forEach(({ previewUrl }) => URL.revokeObjectURL(previewUrl));
    setProductForm(emptyProductForm);
    setPendingProductImages([]);
    setOriginalProductImages([]);
    setEditingProductId(null);
  };

  const handleProductImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    try {
      const files = Array.from(e.target.files ?? []);
      files.forEach(validateImageFile);
      setPendingProductImages((current) => [
        ...current,
        ...files.map((file) => ({ file, previewUrl: URL.createObjectURL(file) })),
      ]);
      e.target.value = "";
    } catch (error) {
      toast({
        title: "Imagem inválida",
        description: error instanceof Error ? error.message : "Não foi possível selecionar a imagem.",
        variant: "destructive",
      });
    }
  };

  const handleProductSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProduct) return;
    if (!productForm.name || !productForm.price || (productForm.image.length === 0 && pendingProductImages.length === 0) || !productForm.category) {
      toast({ title: "Preencha os campos obrigatórios", variant: "destructive" });
      return;
    }

    // Se for produtor comum, força a associação com o ID da loja dele
    const targetProducerId = isSuperAdmin ? (productForm.producerId || undefined) : currentProducer?.id;
    const stockQuantity = Number(productForm.stockQuantity);
    const weightGrams = productForm.weightGrams ? Number(productForm.weightGrams) : undefined;
    const heightCm = productForm.heightCm ? Number(productForm.heightCm) : undefined;
    const widthCm = productForm.widthCm ? Number(productForm.widthCm) : undefined;
    const lengthCm = productForm.lengthCm ? Number(productForm.lengthCm) : undefined;

    if (productForm.stockQuantity.trim() === "" || !Number.isInteger(stockQuantity) || stockQuantity < 0) {
      toast({ title: "Informe um estoque inteiro maior ou igual a zero", variant: "destructive" });
      return;
    }

    if (
      (weightGrams !== undefined && (!Number.isInteger(weightGrams) || weightGrams <= 0))
      || [heightCm, widthCm, lengthCm].some(
        (value) => value !== undefined && (!Number.isFinite(value) || value <= 0),
      )
    ) {
      toast({
        title: "Peso ou dimensões inválidos",
        description: "Use peso inteiro em gramas e dimensões positivas em centímetros.",
        variant: "destructive",
      });
      return;
    }

    if (
      productForm.checkoutStatus === "available"
      && (!targetProducerId || !weightGrams || !heightCm || !widthCm || !lengthCm)
    ) {
      toast({
        title: "Produto incompleto para checkout",
        description: "Vincule um produtor e informe peso e todas as dimensões da embalagem.",
        variant: "destructive",
      });
      return;
    }

    const productId = editingProductId ?? crypto.randomUUID();
    let uploadedImages: string[] = [];

    setSavingProduct(true);
    try {
      uploadedImages = await uploadProductImages(
        pendingProductImages.map(({ file }) => file),
        productId,
        targetProducerId ?? null,
      );

      const product: Product = {
        id: productId,
        name: productForm.name,
        price: parseFloat(productForm.price),
        originalPrice: productForm.originalPrice ? parseFloat(productForm.originalPrice) : undefined,
        image: [...productForm.image, ...uploadedImages],
        category: productForm.category,
        description: productForm.description,
        isNew: productForm.isNew,
        producerId: targetProducerId,
        stockQuantity,
        weightGrams,
        heightCm,
        widthCm,
        lengthCm,
        checkoutStatus: productForm.checkoutStatus,
      };

      const success = await saveProducts(product);
      if (success !== true) {
        await cleanupCatalogImages(uploadedImages, { productId });
        if (success === "invalid-image") throw new Error("Envie a imagem pelo painel. Links externos não são aceitos.");
        throw new Error("O banco recusou a alteração do produto.");
      }

      const removedImages = originalProductImages.filter((image) => !productForm.image.includes(image));
      await cleanupCatalogImages(removedImages, { productId });
      if (currentUser) fetchData(currentUser.id, isSuperAdmin);
      toast({ title: editingProductId ? "Produto atualizado" : "Produto adicionado" });
      resetProductForm();
    } catch (error) {
      toast({
        title: "Erro ao salvar produto",
        description: error instanceof Error ? error.message : "Não foi possível enviar as imagens.",
        variant: "destructive",
      });
    } finally {
      setSavingProduct(false);
    }
  };

  const handleProductEdit = (p: Product) => {
    pendingProductImages.forEach(({ previewUrl }) => URL.revokeObjectURL(previewUrl));
    setPendingProductImages([]);
    setOriginalProductImages(p.image || []);
    setEditingProductId(p.id);
    setProductForm({
      id: p.id,
      name: p.name,
      price: String(p.price),
      originalPrice: p.originalPrice ? String(p.originalPrice) : "",
      image: p.image || [],
      category: p.category,
      description: p.description || "",
      isNew: !!p.isNew,
      producerId: p.producerId || "",
      stockQuantity: String(p.stockQuantity),
      weightGrams: p.weightGrams ? String(p.weightGrams) : "",
      heightCm: p.heightCm ? String(p.heightCm) : "",
      widthCm: p.widthCm ? String(p.widthCm) : "",
      lengthCm: p.lengthCm ? String(p.lengthCm) : "",
      checkoutStatus: p.checkoutStatus,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleProductDelete = async (id: string) => {
    const success = await deleteProductFromDatabase(id);
    if (success) {
      if (currentUser) fetchData(currentUser.id, isSuperAdmin);
      toast({ title: "Produto removido" });
    } else {
      toast({ title: "Erro ao remover produto", variant: "destructive" });
    }
  };

  // --- LÓGICA DE SUPER ADMIN: CRIAR NOVO PRODUTOR COM CONTA ---
  const handleCreateProducerAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingProducer) return;
    const form = e.currentTarget as HTMLFormElement;
    const weakProducerPassword = producerForm.password ? passwordProblem(producerForm.password) : null;
    if (weakProducerPassword) {
      toast({ title: weakProducerPassword, variant: "destructive" });
      return;
    }
    if (!producerForm.name || !producerForm.email || !producerForm.password) {
      toast({ title: "Nome, E-mail e Senha são obrigatórios", variant: "destructive" });
      return;
    }

    setCreatingProducer(true);
    try {
      const res = await createProducerWithAccount(producerForm);
      if (res.success && res.producer) {
        if (producerCreateImage) {
          let uploadedImage: string | null = null;
          try {
            uploadedImage = await uploadProducerImage(producerCreateImage, res.producer.id);
            const saved = await saveProducer({ ...res.producer, image: uploadedImage });
            if (saved === "invalid-image") throw new Error("Envie a imagem pelo painel. Links externos não são aceitos.");
            if (!saved) throw new Error("A conta foi criada, mas a foto não pôde ser vinculada.");
          } catch (error) {
            if (uploadedImage) await cleanupCatalogImages([uploadedImage], { producerId: res.producer.id });
            toast({
              title: "Conta criada sem foto",
              description: error instanceof Error ? error.message : "Envie a foto novamente depois.",
              variant: "destructive",
            });
          }
        }
        toast({ title: "Conta e loja criadas com sucesso!" });
        setProducerForm(emptyProducerCreateForm);
        setProducerCreateImage(null);
        form.reset();
        if (currentUser) fetchData(currentUser.id, isSuperAdmin);
      } else {
        toast({ title: "Erro ao criar produtor", description: res.message, variant: "destructive" });
      }
    } finally {
      setCreatingProducer(false);
    }
  };

  const handleProducerDelete = async (producer: Producer) => {
    if (deletingProducerId) return;
    setDeletingProducerId(producer.id);
    try {
      const result = await deleteProducer(producer.id);
      if (result === "ok" || result === "not-found") {
        toast({ title: result === "ok" ? "Produtor excluído" : "Este produtor já tinha sido excluído", description: producer.name });
        // Sai da lista já: a aba Expedição não pode usar o ID excluído enquanto a recarga não termina
        setProducers((list) => list.filter((p) => p.id !== producer.id));
        // A aba Expedição não pode continuar apontando para o produtor que saiu
        if (currentUser) fetchData(currentUser.id, isSuperAdmin);
      } else {
        toast({
          title: "Não foi possível excluir o produtor",
          description: result === "in-use"
            ? "Ele tem produtos, pedidos ou envios vinculados. Exclua os produtos dele antes; se já houver pedidos, mantenha o cadastro e apenas edite os dados."
            : "Verifique sua conexão e tente novamente.",
          variant: "destructive",
        });
      }
    } finally {
      setDeletingProducerId(null);
    }
  };

  // --- LÓGICA DO PRODUTOR: SENHA ---
  const handleChangeMyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const weakPassword = passwordProblem(newPassword);
    if (weakPassword) {
      toast({ title: weakPassword, variant: "destructive" });
      return;
    }

    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      toast({ title: "Erro ao alterar senha", description: error.message, variant: "destructive" });
    } else {
      toast({ title: "Sua senha foi alterada com sucesso!" });
      setNewPassword("");
    }
  };

  const handleFulfillmentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeFulfillmentForm) return;

    const postalCode = activeFulfillmentForm.originPostalCode.replace(/\D/g, "");
    const state = activeFulfillmentForm.originState.trim().toUpperCase();
    if (
      !activeFulfillmentForm.contactName.trim()
      || !activeFulfillmentForm.contactPhone.replace(/\D/g, "")
      || postalCode.length !== 8
      || !activeFulfillmentForm.originStreet.trim()
      || !activeFulfillmentForm.originNumber.trim()
      || !activeFulfillmentForm.originNeighborhood.trim()
      || !activeFulfillmentForm.originCity.trim()
      || state.length !== 2
    ) {
      toast({
        title: "Preencha os dados obrigatórios de expedição",
        description: "O CEP deve ter 8 números e o estado deve usar uma sigla com 2 letras.",
        variant: "destructive",
      });
      return;
    }

    try {
      await saveFulfillmentProfile({
        ...activeFulfillmentForm,
        originPostalCode: postalCode,
        originState: state,
      });
      toast({ title: "Dados privados de expedição salvos" });
    } catch (error) {
      toast({
        title: "Erro ao salvar os dados de expedição",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    }
  };

  // TELA DE LOGIN (Se não estiver autenticado)
  if (!currentUser) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-muted px-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <CardTitle className="font-artisan text-3xl text-foreground">Acesso ao Painel</CardTitle>
            <p className="text-xs text-muted-foreground mt-1">Entre com seu e-mail e senha de produtor</p>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <Label htmlFor="email">E-mail</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="seu@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div>
                <Label htmlFor="pw">Senha</Label>
                <Input
                  id="pw"
                  type="password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              <TurnstileWidget ref={widget} onToken={setCaptchaToken} />
              <Button type="submit" className="w-full" disabled={!captchaToken || loggingIn}>Entrar</Button>
              <Link to="/" className="block text-center text-sm text-muted-foreground hover:text-primary-text pt-2">
                ← Voltar ao site público
              </Link>
            </form>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!hasPanelAccess) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-muted px-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <CardTitle className="font-artisan text-3xl text-foreground">Acesso ao Painel</CardTitle>
            <p className="text-sm text-muted-foreground mt-1">Esta área é exclusiva para produtores.</p>
          </CardHeader>
          <CardContent className="space-y-3">
            <Link to="/minha-conta" className="block">
              <Button className="w-full">Ir para Minha conta</Button>
            </Link>
            <Button variant="ghost" className="w-full" onClick={handleLogout}>
              <LogOut className="h-4 w-4 mr-2" />Sair
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-background/95 backdrop-blur-sm sticky top-0 z-40">
        <div className="container mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex min-w-0 items-center gap-2 sm:gap-4">
            <Button asChild variant="ghost" size="sm" className="shrink-0">
              <Link to="/" aria-label="Ver site"><ArrowLeft className="h-4 w-4" /><span className="hidden sm:inline">Ver site</span></Link>
            </Button>
            <div className="min-w-0">
              <h1 className="truncate font-artisan text-xl font-semibold">
                {isSuperAdmin ? "Painel Super Admin" : (currentProducer?.name || "Painel do Produtor")}
              </h1>
              <p className="truncate text-xs text-muted-foreground" title={currentUser.email}>{currentUser.email}</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" className="shrink-0" aria-label="Sair" onClick={handleLogout}>
            <LogOut className="h-4 w-4" /><span className="hidden sm:inline">Sair</span>
          </Button>
        </div>
      </header>

      <main className="container mx-auto px-4 py-8">
        {/* Frete parado afeta todas as vendas: aviso visível em qualquer aba */}
        {isSuperAdmin && (() => {
          const attention = melhorEnvioAttention(melhorEnvioStatus);
          return attention && (
            <Alert variant={attention.severity === "error" ? "destructive" : "default"} className="mb-6">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{attention.title}</AlertTitle>
              <AlertDescription>{attention.description}</AlertDescription>
            </Alert>
          );
        })()}
        {openOrder && <FulfillmentOrderDetail shipmentId={openOrder} userId={currentUser.id} showProducer={isSuperAdmin} />}
        {/* Só escondido: formulários em edição nas abas não se perdem ao abrir um pedido */}
        <Tabs value={tab || "products"} onValueChange={setTab} className={openOrder ? "hidden" : "space-y-8"}>
          <TabsList className={`grid w-full ${isSuperAdmin ? "h-auto max-w-5xl grid-cols-2 sm:grid-cols-4 lg:grid-cols-7" : "h-auto max-w-2xl grid-cols-2 sm:grid-cols-4"}`}>
            <TabsTrigger value="products" className="flex min-h-11 items-center gap-2">
              <Package className="h-4 w-4" /> Seus Produtos
            </TabsTrigger>
            <TabsTrigger value="settings" className="flex min-h-11 items-center gap-2">
              {isSuperAdmin ? <UserCheck className="h-4 w-4" /> : <Store className="h-4 w-4" />}
              {isSuperAdmin ? "Gerenciar Produtores" : "Dados da Sua Loja"}
            </TabsTrigger>
            <TabsTrigger value="orders" className="flex min-h-11 items-center gap-2">
              <ClipboardList className="h-4 w-4" /> Pedidos
            </TabsTrigger>
            <TabsTrigger value="fulfillment" className="flex min-h-11 items-center gap-2">
              <Truck className="h-4 w-4" /> Expedição
            </TabsTrigger>
            {isSuperAdmin && (
              <TabsTrigger value="integrations" className="flex min-h-11 items-center gap-2">
                <PlugZap className="h-4 w-4" /> Integrações
              </TabsTrigger>
            )}
            {isSuperAdmin && <TabsTrigger className="min-h-11" value="reviews">Avaliações</TabsTrigger>}
            {isSuperAdmin && <TabsTrigger className="min-h-11" value="attention">Requer atenção</TabsTrigger>}
          </TabsList>
          {currentUser && <TabsContent value="orders"><FulfillmentOrders userId={currentUser.id} showProducer={isSuperAdmin} /></TabsContent>}
          {isSuperAdmin && <TabsContent value="reviews"><ProductReviews moderate /></TabsContent>}
          {isSuperAdmin && <TabsContent value="attention"><AdminAttention melhorEnvio={melhorEnvioStatus} melhorEnvioFailed={melhorEnvioFailed} /></TabsContent>}

          {/* TAB 1: MEUS PRODUTOS */}
          <TabsContent value="products" className="grid grid-cols-1 gap-8 lg:grid-cols-2">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle className="font-artisan">
                  {editingProductId ? "Editar produto" : "Adicionar novo produto"}
                </CardTitle>
                {editingProductId && (
                  <Button variant="ghost" size="sm" onClick={resetProductForm}>
                    <X className="h-4 w-4 mr-1" />Cancelar
                  </Button>
                )}
              </CardHeader>
              <CardContent>
                <form onSubmit={handleProductSubmit} className="space-y-4">
                  <div>
                    <Label htmlFor="product-name">Nome do Produto *</Label>
                    <Input id="product-name" value={productForm.name} onChange={(e) => setProductForm({ ...productForm, name: e.target.value })} />
                  </div>

                  {/* Se for Super Admin, permite escolher para qual produtor vai o produto */}
                  {isSuperAdmin && (
                    <div>
                      <Label htmlFor="product-producer">Vincular ao Produtor / Loja</Label>
                      <select
                        id="product-producer"
                        value={productForm.producerId}
                        onChange={(e) => setProductForm({ ...productForm, producerId: e.target.value })}
                        className="w-full h-10 px-3 py-2 rounded-md border border-input bg-background text-sm"
                      >
                        <option value="">Nenhum / Próprio da Gostodumatu</option>
                        {producers.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor="product-price">Preço (R$) *</Label>
                      <Input id="product-price" type="number" step="0.01" value={productForm.price} onChange={(e) => setProductForm({ ...productForm, price: e.target.value })} />
                    </div>
                    <div>
                      <Label htmlFor="product-original-price">Preço original</Label>
                      <Input id="product-original-price" type="number" step="0.01" value={productForm.originalPrice} onChange={(e) => setProductForm({ ...productForm, originalPrice: e.target.value })} />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor="product-stock">Estoque disponível *</Label>
                      <Input
                        id="product-stock"
                        type="number"
                        min="0"
                        step="1"
                        value={productForm.stockQuantity}
                        onChange={(e) => setProductForm({ ...productForm, stockQuantity: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="product-status">Disponibilidade no checkout *</Label>
                      <select
                        id="product-status"
                        value={productForm.checkoutStatus}
                        onChange={(e) => setProductForm({
                          ...productForm,
                          checkoutStatus: e.target.value as ProductCheckoutStatus,
                        })}
                        className="w-full h-10 px-3 py-2 rounded-md border border-input bg-background text-sm"
                      >
                        <option value="draft">Rascunho</option>
                        <option value="available">Disponível</option>
                        <option value="paused">Pausado</option>
                      </select>
                    </div>
                  </div>

                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">Embalagem usada no frete</legend>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <Label htmlFor="product-weight">Peso (g)</Label>
                        <Input
                          id="product-weight"
                          type="number"
                          min="1"
                          step="1"
                          value={productForm.weightGrams}
                          onChange={(e) => setProductForm({ ...productForm, weightGrams: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="product-height">Altura (cm)</Label>
                        <Input
                          id="product-height"
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={productForm.heightCm}
                          onChange={(e) => setProductForm({ ...productForm, heightCm: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="product-width">Largura (cm)</Label>
                        <Input
                          id="product-width"
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={productForm.widthCm}
                          onChange={(e) => setProductForm({ ...productForm, widthCm: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="product-length">Comprimento (cm)</Label>
                        <Input
                          id="product-length"
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={productForm.lengthCm}
                          onChange={(e) => setProductForm({ ...productForm, lengthCm: e.target.value })}
                        />
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Peso e dimensões são obrigatórios antes de marcar o produto como disponível.
                    </p>
                  </fieldset>

                  <div>
                    <Label htmlFor="product-category">Categoria *</Label>
                    <Input id="product-category" value={productForm.category} onChange={(e) => setProductForm({ ...productForm, category: e.target.value })} placeholder="Ex: Queijos, Mel, Doces..." />
                  </div>

                  <div>
                    <Label htmlFor="product-description">Descrição</Label>
                    <Textarea id="product-description" value={productForm.description} onChange={(e) => setProductForm({ ...productForm, description: e.target.value })} rows={3} />
                  </div>

                  <div>
                    <Label htmlFor="product-images">Imagens do Produto * (Selecione uma ou mais)</Label>
                    <Input id="product-images" type="file" accept="image/*" multiple onChange={handleProductImageUpload} />
                    {productForm.image && productForm.image.length > 0 && (
                      <div className="mt-2 grid grid-cols-4 gap-2">
                        {productForm.image.map((img, idx) => (
                          <div key={idx} className="relative">
                            <img src={img} alt="preview" className="w-full h-20 object-cover rounded-md border border-border" />
                            <button
                              type="button"
                              aria-label={`Remover foto ${idx + 1} do produto`}
                              onClick={() => setProductForm(f => ({ ...f, image: f.image.filter((_, i) => i !== idx) }))}
                              className="absolute top-1 right-1 bg-destructive text-destructive-foreground grid h-11 w-11 place-items-center rounded-full"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {pendingProductImages.length > 0 && (
                      <div className="mt-2 grid grid-cols-4 gap-2">
                        {pendingProductImages.map(({ previewUrl }, idx) => (
                          <div key={previewUrl} className="relative">
                            <img src={previewUrl} alt="Nova imagem" className="w-full h-20 object-cover rounded-md border border-primary/50" />
                            <button
                              type="button"
                              aria-label={`Remover nova foto ${idx + 1} do produto`}
                              onClick={() => setPendingProductImages((current) => {
                                URL.revokeObjectURL(current[idx].previewUrl);
                                return current.filter((_, imageIndex) => imageIndex !== idx);
                              })}
                              className="absolute top-1 right-1 bg-destructive text-destructive-foreground grid h-11 w-11 place-items-center rounded-full"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <label htmlFor="product-new" className="flex items-center gap-2 cursor-pointer">
                    <input id="product-new" type="checkbox" checked={productForm.isNew} onChange={(e) => setProductForm({ ...productForm, isNew: e.target.checked })} />
                    <span className="text-sm">Marcar como novidade</span>
                  </label>

                  <Button type="submit" className="w-full" disabled={savingProduct}>
                    {savingProduct ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4 mr-2" />}
                    {savingProduct ? "Salvando…" : (editingProductId ? "Salvar alterações" : "Cadastrar Produto")}
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="font-artisan">Produtos no seu Catálogo ({products.length})</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 max-h-[70vh] overflow-y-auto">
                {products.length === 0 ? (
                  <p className="text-muted-foreground text-sm text-center py-8">Você ainda não possui produtos cadastrados.</p>
                ) : (
                  products.map((p) => (
                    <div key={p.id} className="flex gap-3 p-3 rounded-lg border border-border hover:shadow-soft transition-organic">
                      <img src={p.image && p.image[0] ? p.image[0] : ""} alt={p.name} className="w-16 h-16 object-cover rounded-md" />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <h4 className="font-medium truncate">{p.name}</h4>
                          {p.isNew && <Badge className="bg-primary text-primary-foreground text-xs">Novo</Badge>}
                          <Badge variant={p.checkoutStatus === "available" ? "default" : "secondary"}>
                            {p.checkoutStatus === "available" ? "Disponível" : p.checkoutStatus === "paused" ? "Pausado" : "Rascunho"}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">{p.category}</p>
                        <p className="text-primary-text font-semibold text-sm">{formatPrice(p.price)}</p>
                        <p className="text-xs text-muted-foreground">Estoque: {p.stockQuantity}</p>
                      </div>
                      <div className="flex flex-col gap-1">
                        <Button size="icon" variant="ghost" aria-label={`Editar produto ${p.name}`} onClick={() => handleProductEdit(p)}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button size="icon" variant="ghost" className="text-destructive" aria-label={`Excluir produto ${p.name}`}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Remover produto?</AlertDialogTitle>
                              <AlertDialogDescription className="break-words">
                                O produto “{p.name}” será removido permanentemente.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancelar</AlertDialogCancel>
                              <AlertDialogAction className={buttonVariants({ variant: "destructive" })} onClick={() => handleProductDelete(p.id)}>
                                Remover
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 2: CONFIGURAÇÕES DA LOJA OU SUPER ADMIN */}
          {/* Montada mesmo oculta: o rascunho (texto e foto escolhida) não se perde ao trocar de aba */}
          <TabsContent value="settings" forceMount className="space-y-8 data-[state=inactive]:hidden">
            {isSuperAdmin ? (
              /* VISÃO DO SUPER ADMIN: CRIAR NOVAS CONTAS DE PRODUTORES */
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
                <Card>
                  <CardHeader>
                    <CardTitle className="font-artisan">Cadastrar Novo Produtor (Gerar Acesso)</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <form onSubmit={handleCreateProducerAccount} className="space-y-4">
                      <div>
                        <Label htmlFor="producer-name">Nome do Produtor / Sítio *</Label>
                        <Input
                          id="producer-name"
                          value={producerForm.name} 
                          onChange={(e) => setProducerForm({ ...producerForm, name: e.target.value })} 
                          placeholder="Ex: Sítio Vista Alegre" 
                          required
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label htmlFor="producer-email">E-mail de Acesso *</Label>
                          <Input
                            id="producer-email"
                            type="email"
                            value={producerForm.email} 
                            onChange={(e) => setProducerForm({ ...producerForm, email: e.target.value })} 
                            placeholder="produtor@email.com" 
                            required
                          />
                        </div>
                        <div>
                          <Label htmlFor="producer-password">Senha Inicial *</Label>
                          <Input
                            id="producer-password"
                            type="password"
                            value={producerForm.password} 
                            onChange={(e) => setProducerForm({ ...producerForm, password: e.target.value })} 
                            placeholder="••••••••" 
                            minLength={10}
                            required
                          />
                        </div>
                      </div>

                      <div>
                        <Label htmlFor="producer-location">Localização</Label>
                        <Input
                          id="producer-location"
                          value={producerForm.location} 
                          onChange={(e) => setProducerForm({ ...producerForm, location: e.target.value })} 
                          placeholder="Ex: Zona Rural, Jardim/MS" 
                        />
                      </div>

                      <div>
                        <Label htmlFor="producer-bio">História do Produtor</Label>
                        <Textarea
                          id="producer-bio"
                          value={producerForm.bio} 
                          onChange={(e) => setProducerForm({ ...producerForm, bio: e.target.value })} 
                          rows={3}
                        />
                      </div>

                      <div>
                        <Label htmlFor="producer-image">Foto do Produtor ou Propriedade</Label>
                        <Input
                          id="producer-image"
                          type="file"
                          accept="image/*"
                          onChange={(e) => {
                            const file = e.target.files?.[0] ?? null;
                            if (!file) return;
                            try {
                              validateImageFile(file);
                              setProducerCreateImage(file);
                            } catch (error) {
                              e.target.value = "";
                              setProducerCreateImage(null);
                              toast({
                                title: "Imagem inválida",
                                description: error instanceof Error ? error.message : undefined,
                                variant: "destructive",
                              });
                            }
                          }}
                        />
                        {producerCreateImage && (
                          <p className="mt-1 text-xs text-muted-foreground">{producerCreateImage.name}</p>
                        )}
                      </div>

                      <Button type="submit" className="w-full" disabled={creatingProducer}>
                        {creatingProducer ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4 mr-2" />}
                        {creatingProducer ? "Cadastrando…" : "Criar Produtor e Liberar Login"}
                      </Button>
                    </form>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="font-artisan">Produtores Cadastrados ({producers.length})</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {producers.map((p) => (
                      <div key={p.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-3">
                        <div className="min-w-0">
                          <h4 className="truncate font-medium">{p.name}</h4>
                          <p className="truncate text-xs text-muted-foreground">{p.location || "Sem local"}</p>
                        </div>
                        <div className="flex shrink-0 gap-1">
                          <Button size="icon" variant="ghost" className="h-11 w-11" aria-label={`Editar produtor ${p.name}`} onClick={(event) => { editTrigger.current = event.currentTarget; setEditingProducer({ producer: p, session: ++editSession.current }); }}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button size="icon" variant="ghost" className="h-11 w-11 text-destructive" aria-label={`Excluir produtor ${p.name}`} disabled={deletingProducerId !== null}>
                                {deletingProducerId === p.id ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>Excluir produtor?</AlertDialogTitle>
                                <AlertDialogDescription className="break-words">
                                  “{p.name}” será removido da loja, junto com a foto e os dados de expedição (contato, endereço de origem e instruções). Produtores com produtos ou pedidos não podem ser excluídos.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel className="min-h-11">Cancelar</AlertDialogCancel>
                                <AlertDialogAction className={`${buttonVariants({ variant: "destructive" })} min-h-11`} onClick={() => handleProducerDelete(p)}>
                                  Excluir
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </div>
                      </div>
                    ))}
                    <Sheet open={editingProducer !== null} onOpenChange={(open) => { if (!open) setEditingProducer(null); }}>
                      <SheetContent className="w-full overflow-y-auto sm:max-w-md" onCloseAutoFocus={(event) => { event.preventDefault(); editTrigger.current?.focus(); }}>
                        <SheetHeader>
                          <SheetTitle className="font-artisan">Editar produtor</SheetTitle>
                          <SheetDescription>Corrija os dados públicos do produtor. O endereço da página dele não muda.</SheetDescription>
                        </SheetHeader>
                        {editingProducer && (
                          <div className="pt-4">
                            <ProducerProfileForm
                              key={editingProducer.session}
                              producer={editingProducer.producer}
                              idPrefix="edit-producer"
                              submitLabel="Salvar alterações"
                              onSaved={() => {
                                const session = editingProducer.session;
                                setEditingProducer((open) => (open?.session === session ? null : open));
                                if (currentUser) fetchData(currentUser.id, isSuperAdmin);
                              }}
                            />
                          </div>
                        )}
                      </SheetContent>
                    </Sheet>
                  </CardContent>
                </Card>
              </div>
            ) : (
              /* VISÃO DO PRODUTOR COMUM: EDITAR SUAS PRÓPRIAS INFORMAÇÕES E SENHA */
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
                <Card>
                  <CardHeader>
                    <CardTitle className="font-artisan">Dados do Seu Sítio / Loja</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {currentProducer ? (
                      <ProducerProfileForm
                        key={currentProducer.id}
                        producer={currentProducer}
                        idPrefix="store"
                        submitLabel="Salvar dados da loja"
                        onSaved={(updated) => {
                          setCurrentProducer(updated);
                          if (currentUser) fetchData(currentUser.id, isSuperAdmin);
                        }}
                      />
                    ) : (
                      <p className="text-muted-foreground text-sm">Sua conta ainda não possui uma loja associada.</p>
                    )}
                  </CardContent>
                </Card>

                {/* Bloco de Trocar Senha */}
                <Card>
                  <CardHeader>
                    <CardTitle className="font-artisan flex items-center gap-2">
                      <KeyRound className="h-5 w-5 text-primary-text" /> Alterar Sua Senha
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <form onSubmit={handleChangeMyPassword} className="space-y-4">
                      <div>
                        <Label htmlFor="store-password">Nova Senha</Label>
                        <Input
                          id="store-password"
                          type="password" 
                          placeholder="Digite a nova senha" 
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                        />
                      </div>
                      <Button type="submit" variant="outline" className="w-full">
                        Atualizar Senha
                      </Button>
                    </form>
                  </CardContent>
                </Card>
              </div>
            )}
          </TabsContent>

          <TabsContent value="fulfillment">
            <Card className="max-w-4xl">
              <CardHeader>
                <CardTitle className="font-artisan">Dados privados de expedição</CardTitle>
                <p className="text-sm text-muted-foreground">
                  Estas informações são usadas para cotação e etiquetas. Elas não aparecem no catálogo público.
                </p>
              </CardHeader>
              <CardContent>
                {isSuperAdmin && producers.length > 0 && (
                  <div className="mb-6">
                    <Label htmlFor="fulfillment-producer">Produtor</Label>
                    <select
                      id="fulfillment-producer"
                      value={selectedFulfillmentProducerId}
                      onChange={(e) => setSelectedFulfillmentProducerId(e.target.value)}
                      className="w-full min-h-11 px-3 py-2 rounded-md border border-input bg-background text-sm"
                    >
                      {producers.map((producer) => (
                        <option key={producer.id} value={producer.id}>{producer.name}</option>
                      ))}
                    </select>
                  </div>
                )}

                {activeFulfillmentForm ? (
                  <form onSubmit={handleFulfillmentSubmit} className="space-y-5">
                    <div className="grid sm:grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="fulfillment-contact-name">Responsável pela expedição *</Label>
                        <Input
                          id="fulfillment-contact-name"
                          value={activeFulfillmentForm.contactName}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, contactName: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="fulfillment-phone">Telefone *</Label>
                        <Input
                          id="fulfillment-phone"
                          inputMode="tel"
                          value={activeFulfillmentForm.contactPhone}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, contactPhone: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="fulfillment-email">E-mail operacional</Label>
                        <Input
                          id="fulfillment-email"
                          type="email"
                          value={activeFulfillmentForm.contactEmail}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, contactEmail: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="fulfillment-tax-id">CPF/CNPJ do remetente</Label>
                        <Input
                          id="fulfillment-tax-id"
                          inputMode="numeric"
                          value={activeFulfillmentForm.taxId}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, taxId: e.target.value })}
                        />
                      </div>
                    </div>

                    <div className="grid sm:grid-cols-[1fr_2fr_1fr] gap-3">
                      <div>
                        <Label htmlFor="fulfillment-postal-code">CEP de origem *</Label>
                        <Input
                          id="fulfillment-postal-code"
                          inputMode="numeric"
                          maxLength={9}
                          value={activeFulfillmentForm.originPostalCode}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, originPostalCode: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="fulfillment-street">Logradouro *</Label>
                        <Input
                          id="fulfillment-street"
                          value={activeFulfillmentForm.originStreet}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, originStreet: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="fulfillment-number">Número *</Label>
                        <Input
                          id="fulfillment-number"
                          value={activeFulfillmentForm.originNumber}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, originNumber: e.target.value })}
                        />
                      </div>
                    </div>

                    <div className="grid sm:grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="fulfillment-complement">Complemento</Label>
                        <Input
                          id="fulfillment-complement"
                          value={activeFulfillmentForm.originComplement}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, originComplement: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="fulfillment-neighborhood">Bairro *</Label>
                        <Input
                          id="fulfillment-neighborhood"
                          value={activeFulfillmentForm.originNeighborhood}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, originNeighborhood: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="fulfillment-city">Cidade *</Label>
                        <Input
                          id="fulfillment-city"
                          value={activeFulfillmentForm.originCity}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, originCity: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="fulfillment-state">UF *</Label>
                        <Input
                          id="fulfillment-state"
                          maxLength={2}
                          value={activeFulfillmentForm.originState}
                          onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, originState: e.target.value.toUpperCase() })}
                        />
                      </div>
                    </div>

                    <div>
                      <Label htmlFor="fulfillment-instructions">Instruções ou restrições especiais</Label>
                      <Textarea
                        id="fulfillment-instructions"
                        rows={3}
                        value={activeFulfillmentForm.specialInstructions}
                        onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, specialInstructions: e.target.value })}
                      />
                    </div>

                    <label htmlFor="fulfillment-active" className="flex items-center gap-2 cursor-pointer">
                      <input id="fulfillment-active"
                        type="checkbox"
                        checked={activeFulfillmentForm.isActive}
                        onChange={(e) => setFulfillmentForm({ ...activeFulfillmentForm, isActive: e.target.checked })}
                      />
                      <span className="text-sm">Origem habilitada para novos pedidos</span>
                    </label>

                    <Button type="submit">Salvar dados de expedição</Button>
                  </form>
                ) : fulfillmentProducerId ? (
                  <p className="text-sm text-muted-foreground" role="status">Carregando dados de expedição...</p>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {isSuperAdmin
                      ? "Cadastre um produtor antes de preencher a expedição."
                      : "Sua conta ainda não possui uma loja associada."}
                  </p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {isSuperAdmin && (
            <TabsContent value="integrations">
              <Card className="max-w-4xl">
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <CardTitle className="font-artisan flex items-center gap-2">
                        <PlugZap className="h-5 w-5 text-primary-text" /> Melhor Envio
                      </CardTitle>
                      <p className="mt-2 text-sm text-muted-foreground">
                        OAuth do frete. Os tokens rotativos ficam criptografados no Vault e nunca chegam ao navegador.
                      </p>
                    </div>
                    <Badge variant={melhorEnvioStatus?.connected ? "default" : "secondary"}>
                      {melhorEnvioStatus?.connected ? "Conectado" : "Não conectado"}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-5">
                  {melhorEnvioStatus && (
                    <div className="rounded-md border border-border p-4 text-sm space-y-2">
                      <p><span className="font-medium">Ambiente:</span> {melhorEnvioStatus.environment}</p>
                      <div>
                        <p className="font-medium">Callback cadastrada no aplicativo:</p>
                        <code className="mt-1 block break-all rounded bg-muted p-2 text-xs">
                          {melhorEnvioStatus.callbackUrl}
                        </code>
                      </div>
                      {melhorEnvioStatus.connection && (
                        <>
                          <p>
                            <span className="font-medium">Access Token válido até:</span>{" "}
                            {new Date(melhorEnvioStatus.connection.access_expires_at).toLocaleString("pt-BR")}
                          </p>
                          <p>
                            <span className="font-medium">Refresh Token válido até:</span>{" "}
                            {new Date(melhorEnvioStatus.connection.refresh_expires_at).toLocaleString("pt-BR")}
                          </p>
                        </>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-3">
                    <Button onClick={handleMelhorEnvioAuthorize} disabled={melhorEnvioLoading}>
                      <ExternalLink className="mr-2 h-4 w-4" />
                      {melhorEnvioStatus?.connected ? "Autorizar novamente" : "Autorizar no Melhor Envio"}
                    </Button>
                    <Button variant="outline" onClick={reloadMelhorEnvioStatus} disabled={melhorEnvioLoading}>
                      <RefreshCw className={`mr-2 h-4 w-4 ${melhorEnvioLoading ? "animate-spin" : ""}`} />
                      Atualizar status
                    </Button>
                    {melhorEnvioStatus?.connected && (
                      <Button variant="outline" onClick={handleMelhorEnvioRefresh} disabled={melhorEnvioLoading}>
                        Renovar token agora
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            </TabsContent>
          )}
        </Tabs>
      </main>
    </div>
  );
};

export default Admin;
