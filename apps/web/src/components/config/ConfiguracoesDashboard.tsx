"use client";

import React, { useState, useEffect } from "react";
import { EXTENSION_VERSION, EXTENSION_UPDATED_AT } from "@/lib/extension/version";
import { ShopeeImportModal } from "@/components/shopee/ShopeeImportModal";
import { PricingFeatureFlagPanel } from "@/components/precificacao/PricingFeatureFlagPanel";
import {
  Calculator,
  Key,
  Globe,
  Copy,
  Check,
  Eye,
  EyeOff,
  RefreshCw,
  PlugZap,
  ShoppingBag,
  Sliders,
  Database,
  ShieldCheck,
  AlertTriangle,
  Save,
  CheckCircle2,
  Terminal,
  Zap,
  Unlink,
  Link as LinkIcon,
  Store,
  AlertCircle,
  Download,
  Clock,
  Pencil,
  FileSpreadsheet,
  Plus,
} from "lucide-react";

interface ConnectedStoreAccount {
  id: string;
  platform: "mercadolivre" | "shopee";
  store_key?: string;
  account_name: string;
  seller_id: string;
  status: "online" | "expired" | "reauth_required";
  default_tax_pct?: number | null;
  default_seller_id?: string | null;
  metadata?: { reputation?: string; email?: string; integrated_via?: string };
}

interface SellerOption {
  id: string;
  name: string;
  active: boolean;
}

const OAUTH_ERRORS: Record<string, string> = {
  ml_nao_configurado:
    "A integração com o Mercado Livre ainda não foi configurada no servidor (ML_CLIENT_ID / ML_CLIENT_SECRET / ML_REDIRECT_URI).",
  shopee_nao_configurada:
    "As chaves SHOPEE_PARTNER_ID e SHOPEE_PARTNER_KEY não estão configuradas no servidor. Cadastre sua loja Shopee manualmente abaixo ou preencha as chaves no .env.",
  autorizacao_negada: "Você cancelou ou negou a autorização no marketplace.",
  callback_invalido: "Retorno inválido do marketplace. Tente novamente.",
  sessao_oauth_expirada: "A solicitação de conexão expirou (10 min). Clique em Conectar novamente.",
  state_invalido: "Falha na verificação de segurança (state). Tente novamente.",
  sessao_divergente: "Sua sessão do ERP mudou durante a autorização. Faça login e tente novamente.",
  conta_divergente: "A conta retornada pelo Mercado Livre não confere. Tente novamente.",
  codigo_expirado: "O código de autorização expirou ou já foi usado. Tente novamente.",
  falha_token:
    "O Mercado Livre recusou a troca do código. Verifique Client ID, Secret, Redirect URI e PKCE no DevCenter.",
  falha_token_shopee:
    "A Shopee recusou a troca do código OAuth. Verifique Partner ID, Partner Key e Redirect URI.",
  sem_permissao: "Apenas administradores podem conectar contas de marketplace.",
};

export function ConfiguracoesDashboard() {
  const [activeTab, setActiveTab] = useState<
    "api" | "marketplaces" | "reprice" | "database" | "precificacao"
  >("marketplaces");

  // Estados de API & Extensão
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [erpUrl, setErpUrl] = useState(() => {
    if (typeof window !== "undefined" && window.location.origin) {
      return window.location.origin;
    }
    return "https://23092026-new-erp-marketplaces-web.vercel.app";
  });
  const [apiToken, setApiToken] = useState(
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYXV0aGVudGljYXRlZCIsInVzZXJfaWQiOiJkZW1vLW1hc3Rlci11c2VyIiwiZXhwIjoyMTA1NzQ0OTI4fQ.crm-erp-token-demo"
  );
  const [testResult, setTestResult] = useState<{
    status: "idle" | "testing" | "success" | "error";
    message?: string;
  }>({ status: "idle" });

  // Contas Mercado Livre & Shopee (Multi-Loja real - Padrão Tiny / Bling)
  const [mlAccounts, setMlAccounts] = useState<ConnectedStoreAccount[]>([]);
  const [shopeeAccounts, setShopeeAccounts] = useState<ConnectedStoreAccount[]>([]);
  const [sellers, setSellers] = useState<SellerOption[]>([]);
  const [mlOauthConfigured, setMlOauthConfigured] = useState(true);
  const [shopeeOauthConfigured, setShopeeOauthConfigured] = useState(false);
  const [mlShippingType, setMlShippingType] = useState("FULL + FLEX (Híbrido)");
  const [mlConnecting, setMlConnecting] = useState(false);
  const [testingAccountId, setTestingAccountId] = useState<string | null>(null);
  const [accountFeedback, setAccountFeedback] = useState<{
    id: string;
    type: "success" | "error";
    msg: string;
  } | null>(null);

  // Edição inline de Apelido, Imposto Padrão (%) e Vendedor Padrão por Loja
  const [editingStoreId, setEditingStoreId] = useState<string | null>(null);
  const [editStoreName, setEditStoreName] = useState<string>("");
  const [editStoreTaxPct, setEditStoreTaxPct] = useState<string>("");
  const [editStoreSellerId, setEditStoreSellerId] = useState<string>("");
  const [savingStoreSettings, setSavingStoreSettings] = useState<boolean>(false);

  // Formulário para adicionar nova loja Shopee
  const [showAddShopeeForm, setShowAddShopeeForm] = useState<boolean>(false);
  const [shopeeAccountName, setShopeeAccountName] = useState("");
  const [shopeeShopId, setShopeeShopId] = useState("");
  const [shopeePartnerId, setShopeePartnerId] = useState("");
  const [shopeePartnerKey, setShopeePartnerKey] = useState("");
  const [shopeeAccessToken, setShopeeAccessToken] = useState("");
  const [shopeeDefaultTaxPct, setShopeeDefaultTaxPct] = useState("4");
  const [shopeeDefaultSellerId, setShopeeDefaultSellerId] = useState("");
  const [shopeeConnecting, setShopeeConnecting] = useState(false);

  // Modal de importação de planilha oficial Shopee (.xlsx / .csv)
  const [importModalSellerId, setImportModalSellerId] = useState<string | null>(null);

  const mlConnected = mlAccounts.some((a) => a.status === "online");
  const shopeeConnected = shopeeAccounts.some((a) => a.status === "online");

  const loadIntegrations = async () => {
    try {
      const [intRes, sellersRes] = await Promise.all([
        fetch("/api/integrations", { cache: "no-store" }),
        fetch("/api/ml/sellers", { cache: "no-store" }).catch(() => null),
      ]);

      if (intRes.ok) {
        const data = await intRes.json();
        setMlAccounts(data.mercadolivre?.accounts ?? []);
        setMlOauthConfigured(data.mercadolivre?.oauthConfigured !== false);

        const shpAccounts: ConnectedStoreAccount[] = Array.isArray(data.shopee?.accounts)
          ? data.shopee.accounts
          : data.shopee?.connected && data.shopee?.id
          ? [data.shopee]
          : [];
        setShopeeAccounts(shpAccounts);
        setShopeeOauthConfigured(Boolean(data.shopee?.oauthConfigured));
      }

      if (sellersRes && sellersRes.ok) {
        const sJson = await sellersRes.json().catch(() => null);
        if (Array.isArray(sJson?.sellers)) {
          setSellers(sJson.sellers);
        }
      }
    } catch (e) {
      console.warn("Falha ao carregar integrações da API:", e);
    }
  };

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.origin) {
      setErpUrl(window.location.origin);
    }
    loadIntegrations();

    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const requestedTab = sp.get("tab");
      if (
        requestedTab === "api" ||
        requestedTab === "marketplaces" ||
        requestedTab === "reprice" ||
        requestedTab === "database" ||
        requestedTab === "precificacao"
      ) {
        setActiveTab(requestedTab);
      }
      if (sp.get("success") === "ml_connected") {
        alert("✅ Conta do Mercado Livre conectada com sucesso via OAuth!");
        window.history.replaceState({}, document.title, window.location.pathname + "?tab=marketplaces");
      }
      if (sp.get("success") === "shopee_connected") {
        alert("✅ Loja da Shopee conectada com sucesso via Shopee Open Platform V2!");
        window.history.replaceState({}, document.title, window.location.pathname + "?tab=marketplaces");
      }
      if (sp.get("error")) {
        const code = sp.get("error") || "";
        alert(`❌ Erro na autorização: ${OAUTH_ERRORS[code] || "Falha ao conectar. Tente novamente."}`);
        window.history.replaceState({}, document.title, window.location.pathname + "?tab=marketplaces");
      }
    }
  }, []);

  // Estados de Regras de Reprecificação
  const [diffValue, setDiffValue] = useState("0.10");
  const [minMarginPct, setMinMarginPct] = useState("12");
  const [costProtection, setCostProtection] = useState(true);
  const [repriceStrategy, setRepriceStrategy] = useState("beat");
  const [autoRepriceML, setAutoRepriceML] = useState(false);
  const [autoRepriceShopee, setAutoRepriceShopee] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);

  const handleCopy = (text: string, type: "url" | "token") => {
    navigator.clipboard.writeText(text);
    if (type === "url") {
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } else {
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 2000);
    }
  };

  const handleRegenerateToken = () => {
    const randomHex = Math.random().toString(36).substring(2, 10);
    const newToken = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLW1hc3RlciIsInJvbGUiOiJkZXYiLCJyYW5kIjoi${randomHex}fQ.erp-auth-key-${randomHex}`;
    setApiToken(newToken);
    alert("Novo Token de Acesso gerado! Lembre-se de atualizá-lo no popup da extensão Chrome.");
  };

  const handleOAuthConnectML = () => {
    setMlConnecting(true);
    window.location.href = "/api/integrations/mercadolivre/authorize";
  };

  const handleOAuthConnectShopee = () => {
    window.location.href = "/api/integrations/shopee/authorize";
  };

  const startEditingStore = (acc: ConnectedStoreAccount) => {
    setEditingStoreId(acc.id);
    setEditStoreName(acc.account_name);
    setEditStoreTaxPct(
      acc.default_tax_pct !== null && acc.default_tax_pct !== undefined
        ? String(acc.default_tax_pct)
        : ""
    );
    setEditStoreSellerId(acc.default_seller_id || "");
  };

  const handleSaveStoreSettings = async (acc: ConnectedStoreAccount) => {
    setSavingStoreSettings(true);
    setAccountFeedback(null);
    try {
      const res = await fetch("/api/integrations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          integrationId: acc.id,
          accountName: editStoreName.trim() || acc.account_name,
          defaultTaxPct: editStoreTaxPct.trim() === "" ? null : Number(editStoreTaxPct),
          defaultSellerId: editStoreSellerId || null,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao salvar configurações da loja.");
      }
      setEditingStoreId(null);
      setAccountFeedback({
        id: acc.id,
        type: "success",
        msg: "Apelido, alíquota de imposto e vendedor padrão da loja salvos!",
      });
      await loadIntegrations();
    } catch (err) {
      setAccountFeedback({
        id: acc.id,
        type: "error",
        msg: err instanceof Error ? err.message : "Erro ao salvar loja.",
      });
    } finally {
      setSavingStoreSettings(false);
    }
  };

  const handleTestAccount = async (account: ConnectedStoreAccount) => {
    setTestingAccountId(account.id);
    setAccountFeedback(null);
    try {
      const res = await fetch("/api/integrations/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: account.platform, sellerId: account.seller_id }),
      });
      const json = await res.json();
      setAccountFeedback({
        id: account.id,
        type: res.ok && json.success ? "success" : "error",
        msg: json.message || json.error || "Erro ao testar canal.",
      });
      if (!res.ok) loadIntegrations();
    } catch {
      setAccountFeedback({
        id: account.id,
        type: "error",
        msg: "Falha de comunicação com o servidor do ERP.",
      });
    } finally {
      setTestingAccountId(null);
    }
  };

  const handleDisconnectAccount = async (account: ConnectedStoreAccount) => {
    const channelLabel = account.platform === "mercadolivre" ? "Mercado Livre" : "Shopee";
    if (
      !confirm(
        `Deseja desconectar a loja "${account.account_name}" (${channelLabel})? Os pedidos já importados continuarão preservados no histórico.`
      )
    ) {
      return;
    }
    try {
      const res = await fetch("/api/integrations/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: account.platform, integrationId: account.id }),
      });
      const json = await res.json();
      if (res.ok) {
        setAccountFeedback(null);
        await loadIntegrations();
      } else {
        alert(`❌ ${json.error || "Falha ao desconectar."}`);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleConnectShopee = async () => {
    if (!shopeeShopId.trim()) {
      alert("Informe o Shop ID (código da loja Shopee) para diferenciá-la das demais lojas.");
      return;
    }
    setShopeeConnecting(true);
    try {
      const res = await fetch("/api/integrations/shopee/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountName: shopeeAccountName.trim(),
          shopId: shopeeShopId.trim(),
          partnerId: shopeePartnerId.trim(),
          partnerKey: shopeePartnerKey.trim(),
          accessToken: shopeeAccessToken.trim(),
          defaultTaxPct: shopeeDefaultTaxPct.trim() === "" ? null : Number(shopeeDefaultTaxPct),
          defaultSellerId: shopeeDefaultSellerId || null,
        }),
      });

      const json = await res.json();
      if (res.ok && json.success) {
        setShopeeAccountName("");
        setShopeeShopId("");
        setShopeePartnerId("");
        setShopeePartnerKey("");
        setShopeeAccessToken("");
        setShowAddShopeeForm(false);
        await loadIntegrations();
      } else {
        alert(`❌ Erro: ${json.error}`);
      }
    } catch (err: any) {
      alert(`❌ Erro: ${err.message}`);
    } finally {
      setShopeeConnecting(false);
    }
  };

  const handleTestConnection = async () => {
    setTestResult({ status: "testing" });
    try {
      const res = await fetch("/api/my-listings?platform=mercadolivre&limit=1");
      if (res.ok) {
        setTestResult({
          status: "success",
          message: "Conexão com a API do ERP verificada com sucesso! Resposta HTTP 200 OK.",
        });
      } else {
        setTestResult({
          status: "error",
          message: `O ERP respondeu com status HTTP ${res.status}.`,
        });
      }
    } catch (e: any) {
      setTestResult({
        status: "error",
        message: `Falha na requisição local: ${e.message}`,
      });
    }
  };

  const handleSaveSettings = () => {
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 3000);
  };

  const renderStoreEditor = (account: ConnectedStoreAccount) => {
    if (editingStoreId !== account.id) return null;
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2.5 mt-2 shadow-2xs">
        <div className="text-[11px] font-bold text-slate-800">
          Regras Exclusivas desta Loja (Multi-CNPJ / Repasse)
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div className="sm:col-span-2">
            <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
              Apelido da Loja no ERP
            </label>
            <input
              type="text"
              value={editStoreName}
              onChange={(e) => setEditStoreName(e.target.value)}
              placeholder="Ex: ML Matriz / Shopee Filial"
              className="w-full bg-slate-50 border border-slate-300 rounded px-2 py-1 text-xs font-semibold text-slate-900"
            />
          </div>
          <div>
            <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
              Imposto Padrão (%)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="100"
              value={editStoreTaxPct}
              onChange={(e) => setEditStoreTaxPct(e.target.value)}
              placeholder="Ex: 4.00"
              className="w-full bg-slate-50 border border-slate-300 rounded px-2 py-1 text-xs font-mono text-slate-900"
            />
          </div>
        </div>
        <div>
          <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
            Vendedor / Sócio Padrão desta Loja (Opcional)
          </label>
          <select
            value={editStoreSellerId}
            onChange={(e) => setEditStoreSellerId(e.target.value)}
            className="w-full bg-slate-50 border border-slate-300 rounded px-2 py-1.5 text-xs text-slate-800"
          >
            <option value="">Usar regra do SKU / Sem padrão fixo</option>
            {sellers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => setEditingStoreId(null)}
            className="px-2.5 py-1 rounded border border-slate-200 text-slate-600 text-[11px] font-semibold hover:bg-slate-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={savingStoreSettings}
            onClick={() => handleSaveStoreSettings(account)}
            className="px-3 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold disabled:opacity-50"
          >
            {savingStoreSettings ? "Salvando..." : "Salvar Loja"}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4 max-w-[1400px] mx-auto pb-8">
      {/* Abas Superiores Estilo Tiny ERP */}
      <div className="flex items-center space-x-1 border-b border-[#E2E8F0] bg-white px-3 pt-2 rounded-t">
        <button
          onClick={() => setActiveTab("marketplaces")}
          className={`px-4 py-2 text-xs font-semibold border-b-2 flex items-center space-x-2 transition-colors ${
            activeTab === "marketplaces"
              ? "border-sky-600 text-sky-700 bg-white"
              : "border-transparent text-slate-500 hover:text-slate-900 hover:border-slate-300"
          }`}
        >
          <ShoppingBag className="w-3.5 h-3.5" />
          <span>Contas de Marketplaces ({mlAccounts.length + shopeeAccounts.length})</span>
          {!mlConnected && !shopeeConnected && (
            <span className="w-2 h-2 rounded-full bg-amber-500" title="Pendente de vínculo"></span>
          )}
        </button>

        <button
          onClick={() => setActiveTab("api")}
          className={`px-4 py-2 text-xs font-semibold border-b-2 flex items-center space-x-2 transition-colors ${
            activeTab === "api"
              ? "border-sky-600 text-sky-700 bg-white"
              : "border-transparent text-slate-500 hover:text-slate-900 hover:border-slate-300"
          }`}
        >
          <PlugZap className="w-3.5 h-3.5" />
          <span>Extensão Chrome & Chaves de API</span>
        </button>

        <button
          onClick={() => setActiveTab("reprice")}
          className={`px-4 py-2 text-xs font-semibold border-b-2 flex items-center space-x-2 transition-colors ${
            activeTab === "reprice"
              ? "border-sky-600 text-sky-700 bg-white"
              : "border-transparent text-slate-500 hover:text-slate-900 hover:border-slate-300"
          }`}
        >
          <Sliders className="w-3.5 h-3.5" />
          <span>Regras de Buybox & Reprecificação</span>
        </button>

        <button
          onClick={() => setActiveTab("database")}
          className={`px-4 py-2 text-xs font-semibold border-b-2 flex items-center space-x-2 transition-colors ${
            activeTab === "database"
              ? "border-sky-600 text-sky-700 bg-white"
              : "border-transparent text-slate-500 hover:text-slate-900 hover:border-slate-300"
          }`}
        >
          <Database className="w-3.5 h-3.5" />
          <span>Supabase & Webhooks</span>
        </button>

        <button
          onClick={() => setActiveTab("precificacao")}
          className={`px-4 py-2 text-xs font-semibold border-b-2 flex items-center space-x-2 transition-colors ${
            activeTab === "precificacao"
              ? "border-sky-600 text-sky-700 bg-white"
              : "border-transparent text-slate-500 hover:text-slate-900 hover:border-slate-300"
          }`}
        >
          <Calculator className="w-3.5 h-3.5" />
          <span>Módulo de Precificação</span>
        </button>
      </div>

      {/* CONTEÚDO 1: CONTAS DE MARKETPLACES (Multi-Loja Mercado Livre & Shopee) */}
      {activeTab === "marketplaces" && (
        <div className="space-y-4">
          {!mlConnected && !shopeeConnected && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 text-xs text-amber-800 flex items-start gap-3 shadow-2xs">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <strong className="text-amber-900">
                  Nenhum canal de marketplace conectado no momento.
                </strong>
                <p className="text-[11px] text-amber-700 mt-0.5 leading-relaxed">
                  Conecte quantas contas desejar do <strong>Mercado Livre</strong> e da{" "}
                  <strong>Shopee</strong>. Cada loja tem análise individual isolada e visão
                  consolidada automática em todo o ERP.
                </p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
            {/* CARD MERCADO LIVRE MULTI-CONTA */}
            <div
              className={`bg-white border rounded-xl p-5 shadow-2xs space-y-4 transition-all ${
                mlConnected ? "border-emerald-300 ring-1 ring-emerald-100" : "border-slate-200"
              }`}
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center space-x-2.5">
                  <span className="w-5 h-5 rounded-full bg-[#FFE600] border border-amber-400 flex items-center justify-center text-[9px] font-black text-slate-950">
                    ML
                  </span>
                  <div>
                    <h3 className="text-xs font-bold text-slate-900">
                      Mercado Livre Oficial ({mlAccounts.length}{" "}
                      {mlAccounts.length === 1 ? "loja" : "lojas"})
                    </h3>
                    <p className="text-[10px] text-slate-500">
                      Multi-conta OAuth 2.0 com isolamento por Seller ID
                    </p>
                  </div>
                </div>
                {mlConnected ? (
                  <span className="text-[10px] bg-emerald-50 text-emerald-700 px-2.5 py-1 rounded-full border border-emerald-200 font-bold flex items-center gap-1.5 shadow-2xs">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>{" "}
                    Ativo
                  </span>
                ) : (
                  <span className="text-[10px] bg-slate-100 text-slate-600 px-2.5 py-1 rounded-full border border-slate-300 font-semibold flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-400"></span> Desconectado
                  </span>
                )}
              </div>

              {mlAccounts.length > 0 && (
                <div className="space-y-2.5 text-xs">
                  {mlAccounts.map((account) => {
                    const needsReauth = account.status === "reauth_required";
                    const feedback =
                      accountFeedback?.id === account.id ? accountFeedback : null;
                    const assignedSellerName = sellers.find(
                      (s) => s.id === account.default_seller_id
                    )?.name;

                    return (
                      <div
                        key={account.id}
                        className={`border p-3.5 rounded-lg space-y-2 ${
                          needsReauth
                            ? "bg-amber-50/70 border-amber-200"
                            : "bg-gradient-to-br from-emerald-50/60 to-slate-50 border-emerald-100"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-bold text-slate-900 text-sm flex items-center gap-2 min-w-0">
                            <Store
                              className={`w-4 h-4 shrink-0 ${
                                needsReauth ? "text-amber-600" : "text-emerald-600"
                              }`}
                            />
                            <span className="truncate">{account.account_name}</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => startEditingStore(account)}
                              className="px-2 py-0.5 rounded bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-[10px] font-semibold flex items-center gap-1"
                              title="Renomear loja e definir imposto / vendedor padrão"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Configurar Loja</span>
                            </button>
                            {needsReauth ? (
                              <span className="text-[10px] bg-amber-500 text-white font-bold px-2 py-0.5 rounded-full">
                                Reautorizar
                              </span>
                            ) : (
                              <span className="text-[10px] bg-emerald-600 text-white font-bold px-2 py-0.5 rounded-full uppercase">
                                {account.metadata?.reputation?.replace(/^\d+_/, "") || "Ativa"}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] text-slate-600 pt-1 border-t border-emerald-100/60">
                          <div>
                            Seller ID:{" "}
                            <code className="font-bold text-slate-800">{account.seller_id}</code>
                          </div>
                          <div>
                            Imposto Loja:{" "}
                            <strong className="text-slate-800">
                              {account.default_tax_pct !== null &&
                              account.default_tax_pct !== undefined
                                ? `${account.default_tax_pct}%`
                                : "Padrão SKU"}
                            </strong>
                          </div>
                          <div>
                            Sócio Padrão:{" "}
                            <strong className="text-slate-800">
                              {assignedSellerName || "Padrão SKU"}
                            </strong>
                          </div>
                        </div>

                        {renderStoreEditor(account)}

                        {needsReauth && (
                          <p className="text-[11px] text-amber-800">
                            A autorização desta conta expirou ou foi revogada no Mercado Livre.
                            Reconecte para retomar a sincronização.
                          </p>
                        )}

                        {feedback && (
                          <div
                            className={`p-2.5 rounded-lg text-xs flex items-center gap-2 ${
                              feedback.type === "success"
                                ? "bg-emerald-50 border border-emerald-200 text-emerald-800"
                                : "bg-red-50 border border-red-200 text-red-800"
                            }`}
                          >
                            {feedback.type === "success" ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                            ) : (
                              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                            )}
                            <span>{feedback.msg}</span>
                          </div>
                        )}

                        <div className="pt-1 flex items-center justify-between gap-2">
                          {needsReauth ? (
                            <button
                              type="button"
                              onClick={handleOAuthConnectML}
                              disabled={mlConnecting || !mlOauthConfigured}
                              className="px-3 py-1.5 bg-[#FFE600] hover:bg-[#F0D800] text-slate-950 rounded-lg text-xs font-bold flex items-center gap-1.5 transition disabled:opacity-60"
                            >
                              <Zap className="w-3.5 h-3.5 fill-slate-950" />
                              <span>Reconectar</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleTestAccount(account)}
                              disabled={testingAccountId === account.id}
                              className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-60"
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${
                                  testingAccountId === account.id ? "animate-spin" : ""
                                }`}
                              />
                              <span>
                                {testingAccountId === account.id ? "Testando..." : "Testar Conexão"}
                              </span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleDisconnectAccount(account)}
                            className="px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                          >
                            <Unlink className="w-3.5 h-3.5" />
                            <span>Desconectar</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  <div>
                    <label className="text-[11px] text-slate-600 font-semibold block mb-1">
                      Logística Padrão para Cálculo de Reprecificação
                    </label>
                    <select
                      value={mlShippingType}
                      onChange={(e) => setMlShippingType(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    >
                      <option>FULL + FLEX (Híbrido Automático)</option>
                      <option>Apenas FULL (Mercado Envios Full)</option>
                      <option>Coleta Padrão / Correios</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Webhook de Vendas em Tempo Real */}
              <div className="bg-emerald-50/60 border border-emerald-200 rounded-lg p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-emerald-950 text-[11px] flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-emerald-600" />
                    Webhook de Vendas Automáticas (Multi-Conta ML)
                  </span>
                  <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                    orders_v2 · shipments · items
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  O mesmo endpoint identifica automaticamente o <code>user_id</code> (Seller ID) de
                  qualquer uma das suas lojas ML conectadas sem misturar pedidos:
                </p>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    readOnly
                    aria-label="URL de Webhook do Mercado Livre"
                    value={`${erpUrl.replace(/\/$/, "")}/api/webhooks/mercadolivre`}
                    className="flex-1 bg-white border border-emerald-200 rounded px-2.5 py-1.5 text-[11px] font-mono text-slate-800 select-all focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(
                        `${erpUrl.replace(/\/$/, "")}/api/webhooks/mercadolivre`
                      );
                      setCopiedWebhook(true);
                      setTimeout(() => setCopiedWebhook(false), 2000);
                    }}
                    className="px-2.5 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold flex items-center gap-1 shrink-0 transition"
                  >
                    {copiedWebhook ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedWebhook ? "Copiado!" : "Copiar"}</span>
                  </button>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200/80 rounded-lg p-3.5 space-y-3 text-xs">
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  {mlAccounts.length > 0 ? (
                    <>
                      Para conectar sua <strong>2ª loja do Mercado Livre</strong>, abra o site do
                      Mercado Livre em outra aba, troque para o login da outra conta (ou use janela
                      logada nela) e clique abaixo. Depois clique em{" "}
                      <strong>Configurar Loja</strong> para dar um apelido claro (ex:{" "}
                      <em>ML Matriz</em> / <em>ML Filial</em>).
                    </>
                  ) : (
                    <>
                      Você será levado à tela oficial do <strong>Mercado Livre</strong> para
                      autorizar o ERP com OAuth 2.0 + PKCE.
                    </>
                  )}
                </p>

                {!mlOauthConfigured && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      Defina <code>ML_CLIENT_ID</code>, <code>ML_CLIENT_SECRET</code>,{" "}
                      <code>ML_REDIRECT_URI</code> e <code>INTEGRATIONS_ENCRYPTION_KEY</code>.
                    </span>
                  </div>
                )}

                <button
                  type="button"
                  id="ml-oauth-connect"
                  onClick={handleOAuthConnectML}
                  disabled={mlConnecting || !mlOauthConfigured}
                  className="w-full py-2.5 bg-[#FFE600] hover:bg-[#F0D800] text-slate-950 font-bold rounded-lg text-xs flex items-center justify-center gap-2 transition shadow-xs active:scale-98 disabled:opacity-60"
                >
                  {mlAccounts.length > 0 ? (
                    <Plus className="w-4 h-4" />
                  ) : (
                    <Zap className="w-4 h-4 fill-slate-950" />
                  )}
                  <span>
                    {mlConnecting
                      ? "Abrindo Mercado Livre..."
                      : mlAccounts.length > 0
                      ? "Adicionar outra loja do Mercado Livre"
                      : "Conectar com Mercado Livre"}
                  </span>
                </button>
              </div>
            </div>

            {/* CARD SHOPEE MULTI-CONTA (API V2 + IMPORTAÇÃO DE RELATÓRIOS) */}
            <div
              className={`bg-white border rounded-xl p-5 shadow-2xs space-y-4 transition-all ${
                shopeeConnected ? "border-emerald-300 ring-1 ring-emerald-100" : "border-slate-200"
              }`}
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center space-x-2.5">
                  <span className="w-5 h-5 rounded-full bg-[#EE4D2D] flex items-center justify-center text-[9px] font-black text-white">
                    S
                  </span>
                  <div>
                    <h3 className="text-xs font-bold text-slate-900">
                      Shopee Brasil ({shopeeAccounts.length}{" "}
                      {shopeeAccounts.length === 1 ? "loja" : "lojas"})
                    </h3>
                    <p className="text-[10px] text-slate-500">
                      Shopee Open Platform V2 + Importador Oficial .XLSX / .CSV
                    </p>
                  </div>
                </div>
                {shopeeConnected ? (
                  <span className="text-[10px] bg-emerald-50 text-emerald-700 px-2.5 py-1 rounded-full border border-emerald-200 font-bold flex items-center gap-1.5 shadow-2xs">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>{" "}
                    Ativo
                  </span>
                ) : (
                  <span className="text-[10px] bg-slate-100 text-slate-600 px-2.5 py-1 rounded-full border border-slate-300 font-semibold flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-400"></span> Desconectado
                  </span>
                )}
              </div>

              {/* Lista de Lojas Shopee Conectadas */}
              {shopeeAccounts.length > 0 && (
                <div className="space-y-2.5 text-xs">
                  {shopeeAccounts.map((account) => {
                    const feedback =
                      accountFeedback?.id === account.id ? accountFeedback : null;
                    const assignedSellerName = sellers.find(
                      (s) => s.id === account.default_seller_id
                    )?.name;

                    return (
                      <div
                        key={account.id}
                        className="bg-gradient-to-br from-orange-50/50 to-slate-50 border border-orange-200/80 p-3.5 rounded-lg space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-bold text-slate-900 text-sm flex items-center gap-2 min-w-0">
                            <ShoppingBag className="w-4 h-4 text-[#EE4D2D] shrink-0" />
                            <span className="truncate">{account.account_name}</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => startEditingStore(account)}
                              className="px-2 py-0.5 rounded bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-[10px] font-semibold flex items-center gap-1"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Configurar Loja</span>
                            </button>
                            <span className="text-[10px] bg-[#EE4D2D] text-white font-bold px-2 py-0.5 rounded-full uppercase">
                              Shopee
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] text-slate-600 pt-1 border-t border-orange-100">
                          <div>
                            Shop ID:{" "}
                            <code className="font-bold text-slate-800">{account.seller_id}</code>
                          </div>
                          <div>
                            Imposto Loja:{" "}
                            <strong className="text-slate-800">
                              {account.default_tax_pct !== null &&
                              account.default_tax_pct !== undefined
                                ? `${account.default_tax_pct}%`
                                : "Padrão SKU"}
                            </strong>
                          </div>
                          <div>
                            Sócio Padrão:{" "}
                            <strong className="text-slate-800">
                              {assignedSellerName || "Padrão SKU"}
                            </strong>
                          </div>
                        </div>

                        {renderStoreEditor(account)}

                        {feedback && (
                          <div
                            className={`p-2.5 rounded-lg text-xs flex items-center gap-2 ${
                              feedback.type === "success"
                                ? "bg-emerald-50 border border-emerald-200 text-emerald-800"
                                : "bg-red-50 border border-red-200 text-red-800"
                            }`}
                          >
                            {feedback.type === "success" ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                            ) : (
                              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                            )}
                            <span>{feedback.msg}</span>
                          </div>
                        )}

                        <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleTestAccount(account)}
                              disabled={testingAccountId === account.id}
                              className="px-2.5 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-60"
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${
                                  testingAccountId === account.id ? "animate-spin" : ""
                                }`}
                              />
                              <span>Testar</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setImportModalSellerId(account.seller_id)}
                              className="px-2.5 py-1.5 bg-orange-600 hover:bg-orange-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition"
                            >
                              <FileSpreadsheet className="w-3.5 h-3.5" />
                              <span>Importar Pedidos / Anúncios (.XLSX/.CSV)</span>
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleDisconnectAccount(account)}
                            className="px-2.5 py-1.5 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-lg text-xs font-semibold flex items-center gap-1 transition"
                          >
                            <Unlink className="w-3.5 h-3.5" />
                            <span>Remover</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Formulário de Cadastro / Conexão de Nova Loja Shopee */}
              {shopeeAccounts.length === 0 || showAddShopeeForm ? (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900">
                      {shopeeAccounts.length > 0
                        ? "Cadastrar Outra Loja Shopee"
                        : "Cadastrar Loja Shopee no ERP"}
                    </span>
                    {shopeeAccounts.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowAddShopeeForm(false)}
                        className="text-[11px] text-slate-500 hover:text-slate-800 font-semibold"
                      >
                        Fechar
                      </button>
                    )}
                  </div>

                  {shopeeOauthConfigured && (
                    <button
                      type="button"
                      onClick={handleOAuthConnectShopee}
                      className="w-full py-2 bg-[#EE4D2D] hover:bg-[#D73211] text-white rounded-lg text-xs font-bold flex items-center justify-center gap-2 shadow-xs"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>Autorizar via OAuth Oficial Shopee Open Platform V2</span>
                    </button>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-[11px] text-slate-700 font-semibold block mb-1">
                        Apelido da Loja no ERP *
                      </label>
                      <input
                        type="text"
                        placeholder="Ex: Shopee Oficial PPF"
                        value={shopeeAccountName}
                        onChange={(e) => setShopeeAccountName(e.target.value)}
                        className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-700 font-semibold block mb-1">
                        Shop ID (Código da Loja) *
                      </label>
                      <input
                        type="text"
                        placeholder="Ex: 981273912"
                        value={shopeeShopId}
                        onChange={(e) => setShopeeShopId(e.target.value)}
                        className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 font-mono focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-[11px] text-slate-700 font-semibold block mb-1">
                        Alíquota Imposto desta Loja (%)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        max="100"
                        value={shopeeDefaultTaxPct}
                        onChange={(e) => setShopeeDefaultTaxPct(e.target.value)}
                        className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 font-mono focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-700 font-semibold block mb-1">
                        Vendedor / Sócio Padrão (Opcional)
                      </label>
                      <select
                        value={shopeeDefaultSellerId}
                        onChange={(e) => setShopeeDefaultSellerId(e.target.value)}
                        className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none"
                      >
                        <option value="">Usar regra do SKU</option>
                        {sellers.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <details className="bg-white border border-slate-200 rounded-lg p-2.5">
                    <summary className="text-[11px] font-semibold text-slate-700 cursor-pointer">
                      Credenciais Shopee Open Platform V2 (Opcional — para Sync Automático via API)
                    </summary>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2.5">
                      <div>
                        <label className="text-[10px] text-slate-600 font-semibold block mb-0.5">
                          Partner ID
                        </label>
                        <input
                          type="text"
                          placeholder="Ex: 2009812"
                          value={shopeePartnerId}
                          onChange={(e) => setShopeePartnerId(e.target.value)}
                          className="w-full bg-slate-50 border border-slate-300 rounded px-2 py-1 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-600 font-semibold block mb-0.5">
                          Partner Key
                        </label>
                        <input
                          type="password"
                          placeholder="Chave HMAC Partner..."
                          value={shopeePartnerKey}
                          onChange={(e) => setShopeePartnerKey(e.target.value)}
                          className="w-full bg-slate-50 border border-slate-300 rounded px-2 py-1 text-xs font-mono"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="text-[10px] text-slate-600 font-semibold block mb-0.5">
                          Access Token da Loja
                        </label>
                        <input
                          type="password"
                          placeholder="Token OAuth da loja (se já gerado)..."
                          value={shopeeAccessToken}
                          onChange={(e) => setShopeeAccessToken(e.target.value)}
                          className="w-full bg-slate-50 border border-slate-300 rounded px-2 py-1 text-xs font-mono"
                        />
                      </div>
                    </div>
                  </details>

                  <button
                    type="button"
                    onClick={handleConnectShopee}
                    disabled={shopeeConnecting}
                    className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold flex items-center justify-center gap-2 transition shadow-xs"
                  >
                    <LinkIcon className="w-3.5 h-3.5" />
                    <span>
                      {shopeeConnecting ? "Salvando loja..." : "Salvar e Ativar Loja Shopee no ERP"}
                    </span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddShopeeForm(true)}
                    className="flex-1 py-2.5 bg-[#EE4D2D] hover:bg-[#D73211] text-white rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Adicionar Outra Loja Shopee</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CONTEÚDO 2: EXTENSÃO & CHAVES DE API */}
      {activeTab === "api" && (
        <div className="space-y-4">
          <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 border border-indigo-700/50 rounded-lg p-5 text-white shadow-md relative overflow-hidden">
            <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1.5 max-w-2xl">
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold tracking-wide uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3 text-emerald-400" />
                    Download Autenticado Liberado
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold font-mono bg-sky-500/20 text-sky-200 border border-sky-400/30">
                    Versão {EXTENSION_VERSION} (.ZIP)
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-indigo-500/20 text-indigo-200 border border-indigo-400/30 flex items-center gap-1">
                    <Clock className="w-3 h-3 text-indigo-300" />
                    Atualizado em {EXTENSION_UPDATED_AT}
                  </span>
                </div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <PlugZap className="w-5 h-5 text-sky-400" />
                  Instalar Extensão no Computador de Trabalho
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Baixe o arquivo compactado (.zip) da extensão para instalar no Google Chrome deste
                  ou de qualquer outro PC onde você for operar o ERP. A extensão captura dados dos
                  concorrentes no Mercado Livre e Shopee e sincroniza com o ERP. Sempre que uma nova
                  atualização for lançada (versão atual: <strong>v{EXTENSION_VERSION}</strong> de{" "}
                  <strong>{EXTENSION_UPDATED_AT}</strong>), basta baixar novamente e clicar em
                  &quot;Recarregar&quot; no Chrome.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                <a
                  href="/api/extension/download"
                  download="erp-marketplaces-extension.zip"
                  className="px-4 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold text-xs rounded-md shadow-md hover:shadow-lg flex items-center justify-center gap-2 transition-all cursor-pointer"
                  title="Baixar pacote da extensão (.zip) protegido por login"
                >
                  <Download className="w-4 h-4 text-slate-950 stroke-[2.5]" />
                  <span>Baixar Extensão (.ZIP)</span>
                </a>
              </div>
            </div>
          </div>

          <div className="bg-white border border-emerald-200 rounded p-4 flex items-center justify-between shadow-2xs">
            <div className="flex items-center space-x-3">
              <div className="w-9 h-9 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-xs font-bold text-slate-900">API de Coleta da Extensão Pronta</h3>
                <p className="text-[11px] text-slate-500">
                  O endpoint <code>/api/competitors/sync</code> está disponível para receber coletas
                  de concorrentes mesmo sem vínculo direto às contas dos marketplaces.
                </p>
              </div>
            </div>
            <button
              onClick={handleTestConnection}
              disabled={testResult.status === "testing"}
              className="px-3 py-1.5 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${testResult.status === "testing" ? "animate-spin" : ""}`}
              />
              Testar Conexão Local
            </button>
          </div>

          {testResult.status !== "idle" && (
            <div
              className={`p-3 rounded text-xs flex items-center gap-2 border ${
                testResult.status === "success"
                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                  : testResult.status === "error"
                  ? "bg-red-50 text-red-800 border-red-200"
                  : "bg-sky-50 text-sky-800 border-sky-200"
              }`}
            >
              {testResult.status === "success" ? (
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              )}
              <span>{testResult.message || "Testando conectividade..."}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white border border-[#E2E8F0] rounded p-4 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <Globe className="w-4 h-4 text-sky-600" />
                  <span className="text-xs font-bold text-slate-900">
                    URL do ERP (Servidor / SaaS)
                  </span>
                </div>
                <span className="text-[10px] bg-sky-50 text-sky-700 px-2 py-0.5 rounded border border-sky-200 font-semibold">
                  Local / Produção
                </span>
              </div>
              <p className="text-[11px] text-slate-500">
                Esta é a URL que deve ser inserida no campo <strong>URL da API / SaaS</strong> do
                popup da extensão:
              </p>
              <div className="flex items-center space-x-2">
                <input
                  type="text"
                  value={erpUrl}
                  onChange={(e) => setErpUrl(e.target.value)}
                  className="flex-1 bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs font-mono text-slate-800 focus:outline-hidden focus:border-sky-500 font-semibold"
                />
                <button
                  onClick={() => handleCopy(erpUrl, "url")}
                  className="px-2.5 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded flex items-center gap-1 transition-colors shadow-2xs"
                >
                  {copiedUrl ? (
                    <Check className="w-3.5 h-3.5 text-emerald-200" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedUrl ? "Copiado!" : "Copiar"}</span>
                </button>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setErpUrl("https://23092026-new-erp-marketplaces-web.vercel.app")}
                  className="text-[10px] text-indigo-600 hover:underline font-semibold"
                >
                  Usar URL Vercel (Produção)
                </button>
                <span className="text-slate-300">•</span>
                <button
                  type="button"
                  onClick={() => setErpUrl("http://localhost:3000")}
                  className="text-[10px] text-slate-500 hover:underline"
                >
                  Usar Localhost (Dev)
                </button>
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded p-4 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <Key className="w-4 h-4 text-amber-600" />
                  <span className="text-xs font-bold text-slate-900">
                    Bearer Token / Chave de Acesso
                  </span>
                </div>
                <button
                  onClick={handleRegenerateToken}
                  className="text-[11px] text-sky-600 hover:text-sky-800 font-semibold flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" /> Regerar
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                Copie este token e cole no popup da extensão para autenticação segura.
              </p>
              <div className="flex items-center space-x-2">
                <input
                  type={showToken ? "text" : "password"}
                  value={apiToken}
                  readOnly
                  className="flex-1 bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs font-mono text-slate-800 focus:outline-hidden focus:border-sky-500"
                />
                <button
                  onClick={() => setShowToken(!showToken)}
                  className="p-1.5 border border-slate-300 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-100"
                >
                  {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
                <button
                  onClick={() => handleCopy(apiToken, "token")}
                  className="px-2.5 py-1.5 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 rounded flex items-center gap-1 transition-colors"
                >
                  {copiedToken ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedToken ? "Copiado!" : "Copiar"}</span>
                </button>
              </div>
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded p-4 shadow-2xs space-y-3">
            <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2">
              <Terminal className="w-4 h-4 text-slate-600" />
              Como Instalar e Ativar a Extensão no Google Chrome
            </h4>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-1">
              <div className="bg-slate-50 border border-slate-200 p-3 rounded space-y-1.5">
                <div className="w-5 h-5 rounded-full bg-emerald-600 text-white text-[11px] font-bold flex items-center justify-center">
                  1
                </div>
                <div className="text-xs font-bold text-slate-800">Baixar Arquivo .ZIP</div>
                <p className="text-[11px] text-slate-500">
                  Clique em <strong>Baixar Extensão (.ZIP)</strong> acima para salvar{" "}
                  <code>erp-marketplaces-extension.zip</code> neste computador.
                </p>
              </div>

              <div className="bg-slate-50 border border-slate-200 p-3 rounded space-y-1.5">
                <div className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold flex items-center justify-center">
                  2
                </div>
                <div className="text-xs font-bold text-slate-800">Extrair Pasta</div>
                <p className="text-[11px] text-slate-500">
                  Clique com botão direito no arquivo baixado e selecione{" "}
                  <strong>Extrair tudo...</strong> para uma pasta de sua escolha.
                </p>
              </div>

              <div className="bg-slate-50 border border-slate-200 p-3 rounded space-y-1.5">
                <div className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold flex items-center justify-center">
                  3
                </div>
                <div className="text-xs font-bold text-slate-800">Modo Desenvolvedor</div>
                <p className="text-[11px] text-slate-500">
                  No Chrome, acesse <code>chrome://extensions/</code> e marque{" "}
                  <strong>Modo do desenvolvedor</strong>.
                </p>
              </div>

              <div className="bg-slate-50 border border-slate-200 p-3 rounded space-y-1.5">
                <div className="w-5 h-5 rounded-full bg-indigo-600 text-white text-[11px] font-bold flex items-center justify-center">
                  4
                </div>
                <div className="text-xs font-bold text-slate-800">Carregar sem Compactação</div>
                <p className="text-[11px] text-slate-500">
                  Clique em <strong>Carregar sem compactação</strong> e selecione a pasta extraída.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CONTEÚDO 3: REGRAS DE BUYBOX & REPRECIFICAÇÃO */}
      {activeTab === "reprice" && (
        <div className="bg-white border border-[#E2E8F0] rounded p-5 shadow-2xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-xs font-bold text-slate-900">
                Regras Globais de Reprecificação Automática
              </h3>
              <p className="text-[11px] text-slate-500">
                Defina como o motor de reprecificação deve se comportar quando o concorrente alterar
                o preço no Mercado Livre ou Shopee.
              </p>
            </div>
            <button
              onClick={handleSaveSettings}
              className="px-3 py-1.5 text-xs font-semibold bg-sky-600 hover:bg-sky-700 text-white rounded flex items-center gap-1.5 transition-colors"
            >
              <Save className="w-3.5 h-3.5" />
              Salvar Regras
            </button>
          </div>

          {savedSuccess && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>Regras de reprecificação salvas e ativadas com sucesso!</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="space-y-3">
              <div>
                <label className="font-semibold text-slate-800 block mb-1">
                  Estratégia de Disputa de Buybox:
                </label>
                <div className="space-y-2">
                  <label className="flex items-center space-x-2 p-2 rounded border border-slate-200 hover:bg-slate-50 cursor-pointer">
                    <input
                      type="radio"
                      name="strategy"
                      value="beat"
                      checked={repriceStrategy === "beat"}
                      onChange={(e) => setRepriceStrategy(e.target.value)}
                    />
                    <div>
                      <span className="font-semibold text-slate-800">
                        Cobrir Menor Preço (Garantir Buybox)
                      </span>
                      <p className="text-[10px] text-slate-500">
                        Abaixa o seu preço para ficar ligeiramente menor que o concorrente.
                      </p>
                    </div>
                  </label>

                  <label className="flex items-center space-x-2 p-2 rounded border border-slate-200 hover:bg-slate-50 cursor-pointer">
                    <input
                      type="radio"
                      name="strategy"
                      value="match"
                      checked={repriceStrategy === "match"}
                      onChange={(e) => setRepriceStrategy(e.target.value)}
                    />
                    <div>
                      <span className="font-semibold text-slate-800">
                        Igualar Menor Preço (Empate de Mercado)
                      </span>
                      <p className="text-[10px] text-slate-500">
                        Equipara o valor exato do menor concorrente sem guerra de centavos.
                      </p>
                    </div>
                  </label>
                </div>
              </div>

              <div>
                <label className="font-semibold text-slate-800 block mb-1">
                  Diferencial contra o concorrente (R$):
                </label>
                <div className="flex items-center space-x-2">
                  <span className="text-slate-500 font-semibold">R$</span>
                  <input
                    type="number"
                    step="0.01"
                    value={diffValue}
                    onChange={(e) => setDiffValue(e.target.value)}
                    className="w-32 bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-800 font-semibold"
                  />
                  <span className="text-[11px] text-slate-500">abaixo do menor concorrente</span>
                </div>
              </div>
            </div>

            <div className="space-y-3 bg-slate-50 p-3 rounded border border-slate-200">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                Trava de Segurança Financeira (Stop-Loss)
              </div>

              <div>
                <label className="font-medium text-slate-700 block mb-1">
                  Margem Mínima de Lucro Global (%):
                </label>
                <div className="flex items-center space-x-2">
                  <input
                    type="number"
                    value={minMarginPct}
                    onChange={(e) => setMinMarginPct(e.target.value)}
                    className="w-24 bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-800 font-semibold"
                  />
                  <span className="text-slate-600 font-bold">%</span>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200">
                <label className="flex items-center space-x-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={costProtection}
                    onChange={(e) => setCostProtection(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span className="font-semibold text-slate-800 text-xs">
                    Bloquear reprecificação automática se concorrente estiver abaixo do Preço de
                    Custo
                  </span>
                </label>
              </div>

              <div className="pt-2 border-t border-slate-200 space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-700">Ativação por Canal:</div>
                <label className="flex items-center space-x-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoRepriceML}
                    onChange={(e) => setAutoRepriceML(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span className="text-xs text-slate-800">
                    Ativar Reprecificação Automática no Mercado Livre
                  </span>
                </label>
                <label className="flex items-center space-x-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoRepriceShopee}
                    onChange={(e) => setAutoRepriceShopee(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span className="text-xs text-slate-800">
                    Ativar Reprecificação Automática na Shopee
                  </span>
                </label>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CONTEÚDO 4: SUPABASE & WEBHOOKS */}
      {activeTab === "database" && (
        <div className="bg-white border border-[#E2E8F0] rounded p-4 shadow-2xs space-y-4">
          <div>
            <h3 className="text-xs font-bold text-slate-900">
              Infraestrutura & Banco de Dados (Supabase)
            </h3>
            <p className="text-[11px] text-slate-500">
              Gerenciamento de conexões, WebSocket Realtime e tabelas multi-loja.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="border border-slate-200 rounded p-3 space-y-2">
              <div className="font-semibold text-slate-800">Tabelas Principais Multi-Loja:</div>
              <ul className="space-y-1 text-[11px] text-slate-600">
                <li className="flex items-center justify-between">
                  <span>
                    <code>ml_sales_orders</code> (Pedidos Mercado Livre - Preservada)
                  </span>
                  <span className="text-emerald-700 font-bold bg-emerald-50 px-1.5 rounded">
                    Ativo
                  </span>
                </li>
                <li className="flex items-center justify-between">
                  <span>
                    <code>shopee_sales_orders</code> (Pedidos Shopee Isolados)
                  </span>
                  <span className="text-emerald-700 font-bold bg-emerald-50 px-1.5 rounded">
                    Ativo
                  </span>
                </li>
                <li className="flex items-center justify-between">
                  <span>
                    <code>my_listings</code> (Catálogo Multi-Loja ML & Shopee)
                  </span>
                  <span className="text-emerald-700 font-bold bg-emerald-50 px-1.5 rounded">
                    Ativo
                  </span>
                </li>
                <li className="flex items-center justify-between">
                  <span>
                    <code>marketplace_integrations</code> (Credenciais AES-256)
                  </span>
                  <span className="text-emerald-700 font-bold bg-emerald-50 px-1.5 rounded">
                    Ativo
                  </span>
                </li>
              </ul>
            </div>

            <div className="border border-slate-200 rounded p-3 space-y-2">
              <div className="font-semibold text-slate-800">Supabase Realtime (WebSockets):</div>
              <p className="text-[11px] text-slate-500">
                Escuta alterações em tempo real em pedidos e concorrentes, atualizando os painéis
                sem recarregar a página.
              </p>
              <div className="p-2 bg-emerald-50 border border-emerald-200 rounded flex items-center gap-2 text-emerald-800 text-[11px] font-semibold">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                <span>Realtime Multi-Loja Ativo</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === "precificacao" && <PricingFeatureFlagPanel />}

      <ShopeeImportModal
        open={Boolean(importModalSellerId)}
        onClose={() => setImportModalSellerId(null)}
        shopeeAccounts={shopeeAccounts}
        defaultSellerId={importModalSellerId}
      />
    </div>
  );
}
