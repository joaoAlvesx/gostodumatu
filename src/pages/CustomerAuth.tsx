import TurnstileWidget, { type TurnstileHandle } from "@/components/TurnstileWidget";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { AlertCircle, LoaderCircle } from "lucide-react";
import AuthCardLayout from "@/components/AuthCardLayout";
import PasswordInput from "@/components/PasswordInput";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { useAuth } from "@/context/useAuth";
import { cn } from "@/lib/utils";
import { PASSWORD_HINT, passwordProblem } from "@/lib/password";
import { authCallbackUrl, safeRedirectPath } from "@/lib/auth";
import { friendlyAuthError } from "@/lib/authErrors";
import { LEGAL } from "@/lib/legal";
import { supabase } from "@/integrations/supabase/client";

export default function CustomerAuth({ mode }: { mode: "login" | "signup" }) {
  useDocumentTitle(mode === "signup" ? "Cadastro" : "Entrar");
  const { user, loading: sessionLoading } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirect = safeRedirectPath(searchParams.get("redirect"));
  const [fullName, setFullName] = useState("");
  const widget = useRef<TurnstileHandle>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googlePending, setGooglePending] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [confirmationSent, setConfirmationSent] = useState(false);

  if (!sessionLoading && user) return <Navigate to={redirect} replace />;

  const handleEmailSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!captchaToken || submitting || (mode === "signup" && !termsAccepted)) return;
    const weakPassword = mode === "signup" ? passwordProblem(password) : null;
    if (weakPassword) {
      setErrorMessage(weakPassword);
      return;
    }
    setSubmitting(true);
    setErrorMessage("");

    try {
      if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            captchaToken,
            // O trigger de criação do perfil registra o aceite desta versão (consent_records, source signup).
            data: { full_name: fullName.trim(), name: fullName.trim(), terms_version: LEGAL.versao },
            emailRedirectTo: authCallbackUrl(redirect),
          },
        });
        if (error) throw error;
        if (data.session) navigate(redirect, { replace: true });
        else setConfirmationSent(true);
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
          options: { captchaToken },
        });
        if (error) throw error;
        navigate(redirect, { replace: true });
      }
    } catch (error) {
      setErrorMessage(friendlyAuthError(error, "Não foi possível autenticar. Tente novamente."));
    } finally {
      widget.current?.reset();
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setSubmitting(true);
    setGooglePending(true);
    setErrorMessage("");
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: authCallbackUrl(redirect) },
      });
      if (error) throw error;
    } catch (error) {
      // Sucesso redireciona para o Google; só a falha (devolvida ou lançada) destrava a tela
      setErrorMessage(friendlyAuthError(error, "Não foi possível entrar com o Google. Tente novamente."));
      setSubmitting(false);
      setGooglePending(false);
    }
  };

  if (confirmationSent) {
    // Para e-mail já cadastrado o Supabase responde igual, sem enviar nada (não revela quem tem conta):
    // a mensagem precisa valer para os dois casos
    return (
      <AuthCardLayout focusTitle title="Confira seu e-mail" description="Se este e-mail ainda não tiver conta, enviamos um link de confirmação.">
        <div className="space-y-4 text-center">
          <p className="text-sm text-muted-foreground">
            Se receber um link de confirmação em <strong className="break-all text-foreground">{email}</strong>, abra-o para concluir o cadastro. Confira também a caixa de spam.
          </p>
          <p className="text-sm font-medium">Já tem conta com este e-mail?</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button asChild className="min-h-11"><Link to={{ pathname: "/entrar", search: searchParams.toString() }}>Entrar</Link></Button>
            <Button asChild variant="outline" className="min-h-11"><Link to="/recuperar-senha">Recuperar senha</Link></Button>
          </div>
          <Button variant="ghost" className="min-h-11 w-full" onClick={() => setConfirmationSent(false)}>
            Usar outro e-mail
          </Button>
        </div>
      </AuthCardLayout>
    );
  }

  const isSignup = mode === "signup";
  return (
    <AuthCardLayout
      title={isSignup ? "Criar sua conta" : "Entrar"}
      description={isSignup ? "Cadastre-se para salvar endereços e acompanhar pedidos." : "Acesse seus endereços e pedidos."}
    >
      <div className="space-y-5">
        {/* Alternância Entrar/Criar conta; mantém o ?redirect= para voltar ao checkout depois */}
        <nav aria-label="Entrar ou criar conta" className="grid grid-cols-2 rounded-lg bg-muted p-1">
          {([["login", "/entrar", "Entrar"], ["signup", "/cadastro", "Criar conta"]] as const).map(([value, path, label]) => (
            <Link
              key={value}
              to={{ pathname: path, search: searchParams.toString() }}
              replace
              aria-current={mode === value ? "page" : undefined}
              // Durante o envio, trocar de aba montaria outro formulário e permitiria um segundo envio em paralelo
              aria-disabled={submitting || undefined}
              tabIndex={submitting ? -1 : undefined}
              onClick={(event) => { if (submitting) event.preventDefault(); }}
              className={cn(
                "flex h-11 items-center justify-center rounded-md text-sm font-medium transition-colors",
                submitting && "pointer-events-none opacity-60",
                mode === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </Link>
          ))}
        </nav>

        {errorMessage && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        )}

        <Button type="button" variant="outline" size="lg" className="w-full" onClick={handleGoogleSignIn} disabled={submitting}>
          {googlePending ? <LoaderCircle className="animate-spin" /> : <span className="text-base font-bold">G</span>} Continuar com Google
        </Button>

        <div className="flex items-center gap-3">
          <Separator className="flex-1" />
          <span className="text-xs uppercase text-muted-foreground">ou</span>
          <Separator className="flex-1" />
        </div>

        <form onSubmit={handleEmailSubmit} className="space-y-4">
          {isSignup && (
            <div className="space-y-2">
              <Label htmlFor="full-name">Nome completo</Label>
              <Input id="full-name" autoComplete="name" value={fullName} onChange={(event) => setFullName(event.target.value)} required />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="customer-email">E-mail</Label>
            <Input id="customer-email" type="email" inputMode="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="customer-password">Senha</Label>
              {!isSignup && <Link to="/recuperar-senha" className="py-1 text-sm text-primary-text hover:underline">Esqueci minha senha</Link>}
            </div>
            <PasswordInput
              id="customer-password"
              autoComplete={isSignup ? "new-password" : "current-password"}
              minLength={isSignup ? 10 : undefined}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
            {isSignup && <p className="text-xs text-muted-foreground">{PASSWORD_HINT}</p>}
          </div>
          {isSignup && (
            <div className="flex items-start gap-2">
              <Checkbox
                id="accept-terms"
                className="mt-0.5 h-5 w-5"
                checked={termsAccepted}
                onCheckedChange={(checked) => setTermsAccepted(checked === true)}
                aria-required="true"
              />
              <Label htmlFor="accept-terms" className="text-sm font-normal leading-snug text-muted-foreground">
                Li e aceito os{" "}
                <Link to="/termos" target="_blank" className="text-primary-text underline">Termos de Uso</Link> e a{" "}
                <Link to="/privacidade" target="_blank" className="text-primary-text underline">Política de Privacidade</Link>.
              </Label>
            </div>
          )}
          <TurnstileWidget ref={widget} onToken={setCaptchaToken} />
          <Button type="submit" size="lg" className="w-full" disabled={!captchaToken || submitting || sessionLoading || (isSignup && !termsAccepted)}>
            {submitting && !googlePending && <LoaderCircle className="animate-spin" />}
            {isSignup ? "Criar conta" : "Entrar com e-mail"}
          </Button>
        </form>

      </div>
    </AuthCardLayout>
  );
}
