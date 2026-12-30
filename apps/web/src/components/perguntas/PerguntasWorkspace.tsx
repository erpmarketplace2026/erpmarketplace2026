"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  FileSpreadsheet,
  Hash,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  ShoppingBag,
  Trash2,
  Truck,
  User,
} from "lucide-react";
import { Header } from "@/components/layout/Header";
import {
  DEFAULT_QUICK_REPLY_TEMPLATES,
  extractBuyerFirstName,
  extractDefaultQuoteProductLabel,
  formatCustomerDisplayForSheet,
  formatStateUfFull,
  interpolateQuickReplyTemplate,
  replaceGreetingBuyerFirstName,
  type QuickReplyTemplate,
} from "@/lib/perguntas/cep-and-freight";
import {
  apiFetchMlQuestions,
  apiFetchShopeeQuestions,
  apiSaveFreightQuote,
  apiSendMlAnswer,
  type MlQuestionDto,
  type MlQuestionsResponseDto,
  type ShopeeQuestionsResponseDto,
} from "@/lib/perguntas/perguntas-client";
import {
  FreightQuoteBuilderCard,
  type FreightQuoteDraftSnapshot,
} from "./FreightQuoteBuilderCard";
import { FreightQuotesSheetTab } from "./FreightQuotesSheetTab";

type ChannelTab = "mercadolivre" | "shopee" | "planilha";

const CUSTOM_TEMPLATES_STORAGE_KEY = "erp_perguntas_custom_templates_v1";
const KNOWN_BUYER_NAMES_STORAGE_KEY = "erp_perguntas_known_buyer_names_v1";
const RECENTLY_ANSWERED_ML_STORAGE_KEY = "erp_perguntas_recently_answered_ml_v1";
const RECENTLY_ANSWERED_TTL_MS = 10 * 60 * 1000;

function loadRecentlyAnsweredMlIds(): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(RECENTLY_ANSWERED_ML_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    const now = Date.now();
    const fresh: Record<string, number> = {};
    for (const [id, ts] of Object.entries(parsed)) {
      if (typeof ts === "number" && now - ts < RECENTLY_ANSWERED_TTL_MS) {
        fresh[id] = ts;
      }
    }
    return fresh;
  } catch {
    return {};
  }
}

function formatBRL(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatRelativeTimePtBr(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "—";
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return "Agora";
  if (diffMin < 60) return `Há ${diffMin} min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `Há ${diffH}h`;
  const diffD = Math.floor(diffH / 24);
  return `Há ${diffD} dia${diffD > 1 ? "s" : ""}`;
}

export function PerguntasWorkspace() {
  const [channel, setChannel] = useState<ChannelTab>("mercadolivre");

  // Estado Mercado Livre
  const [mlData, setMlData] = useState<MlQuestionsResponseDto | null>(null);
  const [mlLoading, setMlLoading] = useState<boolean>(true);
  const [mlError, setMlError] = useState<string | null>(null);
  const [mlStatusFilter, setMlStatusFilter] = useState<"UNANSWERED" | "ANSWERED">(
    "UNANSWERED"
  );
  const [mlSellerFilter, setMlSellerFilter] = useState<string>("all");
  const [onlyFreightFilter, setOnlyFreightFilter] = useState<boolean>(false);
  const [includeOldMl, setIncludeOldMl] = useState<boolean>(false);
  const [activeIdx, setActiveIdx] = useState<number>(0);

  const [answerText, setAnswerText] = useState<string>("");
  const [sendingAnswer, setSendingAnswer] = useState<boolean>(false);
  const [sendAnswerError, setSendAnswerError] = useState<string | null>(null);
  const [recentlyAnsweredMl, setRecentlyAnsweredMl] = useState<
    Record<string, number>
  >(() => loadRecentlyAnsweredMlIds());
  const [confirmSendMode, setConfirmSendMode] = useState<
    null | "send_only" | "send_and_save"
  >(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Estado Shopee (100% isolado do ML)
  const [shopeeData, setShopeeData] = useState<ShopeeQuestionsResponseDto | null>(null);
  const [shopeeLoading, setShopeeLoading] = useState<boolean>(false);
  const [shopeeError, setShopeeError] = useState<string | null>(null);
  const [shopeeDraftText, setShopeeDraftText] = useState<string>("");
  const [shopeeBuyerName, setShopeeBuyerName] = useState<string>("");
  const [quotesRefreshSignal, setQuotesRefreshSignal] = useState<number>(0);

  // Respostas rápidas (padrão + personalizadas salvas localmente)
  const [customTemplates, setCustomTemplates] = useState<QuickReplyTemplate[]>([]);
  const [addingTemplate, setAddingTemplate] = useState<boolean>(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [newTplTitle, setNewTplTitle] = useState<string>("");
  const [newTplBody, setNewTplBody] = useState<string>("");

  // Rascunho ao vivo da cotação (para preencher templates rápidos automaticamente)
  const [mlFreightDraft, setMlFreightDraft] = useState<FreightQuoteDraftSnapshot | null>(null);
  const [shopeeFreightDraft, setShopeeFreightDraft] =
    useState<FreightQuoteDraftSnapshot | null>(null);

  // Memória local de nomes reais dos compradores (apelido ML -> nome real digitado, ex: SORA1605827 -> Rafael Soares)
  const [knownBuyerNames, setKnownBuyerNames] = useState<Record<string, string>>({});
  const [mlCustomBuyerName, setMlCustomBuyerName] = useState<string>("");

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(CUSTOM_TEMPLATES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setCustomTemplates(parsed);
      }
      const rawBuyers = window.localStorage.getItem(KNOWN_BUYER_NAMES_STORAGE_KEY);
      if (rawBuyers) {
        const parsedBuyers = JSON.parse(rawBuyers);
        if (parsedBuyers && typeof parsedBuyers === "object") {
          setKnownBuyerNames(parsedBuyers);
        }
      }
    } catch {
      // Ignora erro de storage
    }
  }, []);

  const allTemplates = useMemo(
    () => [...DEFAULT_QUICK_REPLY_TEMPLATES, ...customTemplates],
    [customTemplates]
  );

  const loadMlQuestions = useCallback(async () => {
    setMlLoading(true);
    setMlError(null);
    try {
      const res = await apiFetchMlQuestions({
        status: mlStatusFilter,
        sellerId: mlSellerFilter,
        limit: 50,
        includeOld: includeOldMl,
      });
      setMlData(res);
      setActiveIdx(0);
    } catch (err) {
      setMlError(
        err instanceof Error ? err.message : "Erro ao carregar perguntas do Mercado Livre."
      );
    } finally {
      setMlLoading(false);
    }
  }, [mlStatusFilter, mlSellerFilter, includeOldMl]);

  const loadShopeeQuestions = useCallback(async () => {
    setShopeeLoading(true);
    setShopeeError(null);
    try {
      const res = await apiFetchShopeeQuestions();
      setShopeeData(res);
    } catch (err) {
      setShopeeError(
        err instanceof Error ? err.message : "Erro ao consultar atendimento Shopee."
      );
    } finally {
      setShopeeLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMlQuestions();
  }, [loadMlQuestions]);

  useEffect(() => {
    if (channel === "shopee" && !shopeeData && !shopeeLoading) {
      void loadShopeeQuestions();
    }
  }, [channel, shopeeData, shopeeLoading, loadShopeeQuestions]);

  const liveUnansweredBase = useMemo(() => {
    const rawList = mlData?.questions ?? [];
    if (mlStatusFilter !== "UNANSWERED") return rawList;
    return rawList.filter((q) => !recentlyAnsweredMl[String(q.id)]);
  }, [mlData?.questions, mlStatusFilter, recentlyAnsweredMl]);

  const visibleMlQuestions = useMemo(() => {
    if (!onlyFreightFilter) return liveUnansweredBase;
    return liveUnansweredBase.filter((q) => q.freightIntent.isFreightQuestion);
  }, [liveUnansweredBase, onlyFreightFilter]);

  const liveSummary = useMemo(() => {
    const hiddenByRecent =
      mlStatusFilter === "UNANSWERED"
        ? (mlData?.questions ?? []).length - liveUnansweredBase.length
        : 0;
    return {
      totalUnanswered: Math.max(
        0,
        (mlData?.summary.totalUnanswered ?? 0) - hiddenByRecent
      ),
      totalFreightQuestions: liveUnansweredBase.filter(
        (q) => q.freightIntent.isFreightQuestion
      ).length,
      totalOverdue: liveUnansweredBase.filter((q) => q.isOverdue).length,
    };
  }, [mlData, mlStatusFilter, liveUnansweredBase]);

  const activeQuestion: MlQuestionDto | null =
    visibleMlQuestions[activeIdx] ?? visibleMlQuestions[0] ?? null;

  const activeBuyerMemoryKey = useMemo(() => {
    if (!activeQuestion) return "";
    if (activeQuestion.buyerNickname) {
      return `nick:${activeQuestion.buyerNickname.toUpperCase()}`;
    }
    if (activeQuestion.buyerId) {
      return `id:${activeQuestion.buyerId}`;
    }
    return `q:${activeQuestion.id}`;
  }, [activeQuestion]);

  useEffect(() => {
    setAnswerText(activeQuestion?.answerText ?? "");
    setConfirmSendMode(null);
    setSendAnswerError(null);
    if (!activeQuestion) {
      setMlCustomBuyerName("");
      return;
    }
    const remembered = activeBuyerMemoryKey
      ? knownBuyerNames[activeBuyerMemoryKey] || ""
      : "";
    setMlCustomBuyerName(remembered || activeQuestion.buyerFirstName || "");
  }, [
    activeQuestion?.id,
    activeQuestion?.answerText,
    activeQuestion?.buyerFirstName,
    activeBuyerMemoryKey,
    knownBuyerNames,
  ]);

  const effectiveMlFirstName = useMemo(
    () =>
      extractBuyerFirstName(mlCustomBuyerName) ||
      extractBuyerFirstName(activeQuestion?.buyerFirstName) ||
      "",
    [mlCustomBuyerName, activeQuestion?.buyerFirstName]
  );

  const effectiveMlSheetCustomerName = useMemo(
    () =>
      formatCustomerDisplayForSheet({
        realOrTypedName: mlCustomBuyerName || activeQuestion?.buyerFirstName || null,
        nickname: activeQuestion?.buyerNickname || activeQuestion?.buyerName || null,
      }),
    [
      mlCustomBuyerName,
      activeQuestion?.buyerFirstName,
      activeQuestion?.buyerNickname,
      activeQuestion?.buyerName,
    ]
  );

  const handleMlBuyerNameChange = (rawInput: string) => {
    setMlCustomBuyerName(rawInput);
    // Atualiza ao vivo a saudação da caixa de resposta se já houver um rascunho montado!
    setAnswerText((curr) => replaceGreetingBuyerFirstName(curr, rawInput));

    if (activeBuyerMemoryKey) {
      const clean = rawInput.replace(/\([^)]*\)/g, " ").trim();
      setKnownBuyerNames((prev) => {
        const next = { ...prev };
        if (clean) {
          next[activeBuyerMemoryKey] = clean;
        } else {
          delete next[activeBuyerMemoryKey];
        }
        try {
          window.localStorage.setItem(
            KNOWN_BUYER_NAMES_STORAGE_KEY,
            JSON.stringify(next)
          );
        } catch {
          // Ignora
        }
        return next;
      });
    }
  };

  const persistCustomTemplates = useCallback((updated: QuickReplyTemplate[]) => {
    setCustomTemplates(updated);
    try {
      window.localStorage.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignora erro de storage
    }
  }, []);

  const handleSaveCustomTemplate = () => {
    const cleanTitle = newTplTitle.trim();
    const cleanBody = newTplBody.trim();
    if (!cleanTitle || !cleanBody) return;

    if (editingTemplateId) {
      const updated = customTemplates.map((tpl) =>
        tpl.id === editingTemplateId
          ? { ...tpl, title: cleanTitle, body: cleanBody }
          : tpl
      );
      persistCustomTemplates(updated);
      setFeedback({ type: "success", message: `Modelo "${cleanTitle}" atualizado.` });
    } else {
      const next: QuickReplyTemplate = {
        id: `custom-${Date.now()}`,
        title: cleanTitle,
        category: "geral",
        body: cleanBody,
      };
      persistCustomTemplates([...customTemplates, next]);
      setFeedback({ type: "success", message: `Modelo "${cleanTitle}" salvo.` });
    }

    setEditingTemplateId(null);
    setNewTplTitle("");
    setNewTplBody("");
    setAddingTemplate(false);
  };

  const handleStartEditCustomTemplate = (tpl: QuickReplyTemplate) => {
    if (tpl.isDefault) return;
    setEditingTemplateId(tpl.id);
    setNewTplTitle(tpl.title);
    setNewTplBody(tpl.body);
    setAddingTemplate(true);
  };

  const handleDeleteCustomTemplate = (tpl: QuickReplyTemplate) => {
    if (tpl.isDefault) return;
    const updated = customTemplates.filter((item) => item.id !== tpl.id);
    persistCustomTemplates(updated);
    if (editingTemplateId === tpl.id) {
      setEditingTemplateId(null);
      setNewTplTitle("");
      setNewTplBody("");
      setAddingTemplate(false);
    }
    setFeedback({ type: "success", message: `Modelo "${tpl.title}" excluído.` });
  };

  const handleCancelTemplateEditor = () => {
    setEditingTemplateId(null);
    setNewTplTitle("");
    setNewTplBody("");
    setAddingTemplate(false);
  };

  const handleCopyText = async (txt: string) => {
    if (!txt.trim()) return;
    try {
      await navigator.clipboard.writeText(txt);
      setFeedback({ type: "success", message: "Texto copiado para a área de transferência." });
    } catch {
      setFeedback({ type: "error", message: "Não foi possível copiar automaticamente." });
    }
  };

  const handleSendAnswerToMl = async (saveToSheet: boolean) => {
    if (!activeQuestion) return;
    const clean = answerText.trim();
    if (clean.length < 2) {
      setFeedback({ type: "error", message: "Digite a resposta antes de enviar." });
      return;
    }

    setSendingAnswer(true);
    setFeedback(null);
    setSendAnswerError(null);
    try {
      const res = await apiSendMlAnswer({
        sellerId: activeQuestion.sellerId,
        questionId: activeQuestion.id,
        text: clean,
      });

      // Salva na planilha apenas quando escolhido "Enviar ao ML + Salvar na Planilha",
      // sem duplicar caso o operador já tenha clicado em "Salvar na Planilha" antes!
      let sheetNote = "";
      if (saveToSheet) {
        const draft = mlFreightDraft;
        const cleanCep = (draft?.cep ?? "").replace(/\D/g, "");

        if (draft && cleanCep.length === 8) {
          const alreadySavedSameData =
            draft.savedSignature != null &&
            draft.savedSignature === draft.currentSignature;

          if (alreadySavedSameData) {
            sheetNote = " (Cotação já estava salva na planilha, sem duplicar.)";
          } else {
            try {
              const informedDaysNum = Number(
                String(draft.deliveryBusinessDays || "").replace(/\D/g, "")
              );
              const carrierDaysNum =
                draft.carrierDeliveryBusinessDays != null &&
                draft.carrierDeliveryBusinessDays > 0
                  ? draft.carrierDeliveryBusinessDays
                  : Number.isFinite(informedDaysNum) && informedDaysNum > 0
                  ? informedDaysNum
                  : null;
              const saveRes = await apiSaveFreightQuote({
                channel: "mercadolivre",
                carrierName: draft.carrierName || "Translovato",
                customerName: effectiveMlSheetCustomerName,
                kitLabel: draft.kitLabel || activeQuestion.item.title,
                cep: cleanCep,
                city: draft.city ?? null,
                stateUf: draft.uf ? formatStateUfFull(draft.uf) : null,
                listingItemId: activeQuestion.itemId,
                questionId: activeQuestion.id,
                productInvoiceValue: draft.productInvoiceValue,
                freightQuote1Amount: draft.freightQuote1Amount,
                deliveryBusinessDays: carrierDaysNum,
                informedDeliveryBusinessDays:
                  Number.isFinite(informedDaysNum) && informedDaysNum > 0
                    ? informedDaysNum
                    : carrierDaysNum,
                quote1Code: draft.quote1Code,
                freightQuote2Amount: draft.freightQuote2Amount,
                quote2Code: draft.quote2Code,
                marginPct: 5,
                freightInformedAmount: draft.freightPriceRs,
              });
              setQuotesRefreshSignal((n) => n + 1);
              sheetNote = saveRes.deduplicated
                ? " Cotação atualizada na planilha (sem duplicar)."
                : " Cotação salva na planilha!";
            } catch {
              sheetNote =
                " (Atenção: resposta enviada ao ML, mas não foi possível salvar na planilha automaticamente.)";
            }
          }
        } else {
          sheetNote = " (Sem CEP válido preenchido para salvar na planilha.)";
        }
      }

      const answeredIdStr = String(activeQuestion.id);

      setFeedback({ type: "success", message: `${res.message}${sheetNote}` });
      setConfirmSendMode(null);
      setSendAnswerError(null);
      setAnswerText("");

      // Marca como respondida localmente (evita reaparecer por cache de alguns segundos da API do ML)
      setRecentlyAnsweredMl((prev) => {
        const next = { ...prev, [answeredIdStr]: Date.now() };
        try {
          window.sessionStorage.setItem(
            RECENTLY_ANSWERED_ML_STORAGE_KEY,
            JSON.stringify(next)
          );
        } catch {
          // ignore storage quota errors
        }
        return next;
      });

      // Remove a pergunta respondida da fila local imediatamente e atualiza todos os contadores
      setMlData((prev) => {
        if (!prev) return prev;
        const remaining = prev.questions.filter(
          (q) => String(q.id) !== answeredIdStr
        );
        return {
          ...prev,
          questions: remaining,
          summary: {
            ...prev.summary,
            totalUnanswered: Math.max(0, prev.summary.totalUnanswered - 1),
            totalFreightQuestions: remaining.filter(
              (q) => q.freightIntent.isFreightQuestion
            ).length,
            totalOverdue: remaining.filter((q) => q.isOverdue).length,
            totalLoaded: remaining.length,
          },
        };
      });
      setActiveIdx((prev) => Math.max(0, Math.min(prev, visibleMlQuestions.length - 2)));
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Erro ao enviar resposta ao ML.";
      setSendAnswerError(msg);
      setConfirmSendMode(null);
      setFeedback({
        type: "error",
        message: msg,
      });
    } finally {
      setSendingAnswer(false);
    }
  };

  const progressPct =
    visibleMlQuestions.length > 0
      ? Math.round(((activeIdx + 1) / visibleMlQuestions.length) * 100)
      : 0;

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F6F8]">
      <Header platformName="Perguntas & Atendimento (Pré-Venda)" />

      <main className="flex-1 p-4 md:p-5 max-w-[1560px] w-full mx-auto space-y-4">
        {/* Seletor de Canal Isolado: Mercado Livre vs Shopee */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-2xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setChannel("mercadolivre");
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-extrabold border transition-all ${
                channel === "mercadolivre"
                  ? "bg-[#FFE600] text-slate-950 border-amber-400 shadow-xs"
                  : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
              }`}
            >
              <MessageSquare className="w-4 h-4" />
              <span>Mercado Livre</span>
              {mlData && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-slate-900 text-white">
                  {mlData.summary.totalUnanswered}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setChannel("shopee");
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-extrabold border transition-all ${
                channel === "shopee"
                  ? "bg-[#EE4D2D] text-white border-[#D73211] shadow-xs"
                  : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
              }`}
            >
              <ShoppingBag className="w-4 h-4" />
              <span>Shopee</span>
              {shopeeData && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-black/20 text-white">
                  {shopeeData.conversations.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setChannel("planilha");
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-extrabold border transition-all ${
                channel === "planilha"
                  ? "bg-emerald-700 text-white border-emerald-800 shadow-xs"
                  : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>Planilha de Cotações</span>
            </button>
          </div>

          {channel !== "planilha" && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={channel === "mercadolivre" ? mlLoading : shopeeLoading}
                onClick={() =>
                  channel === "mercadolivre"
                    ? void loadMlQuestions()
                    : void loadShopeeQuestions()
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    (channel === "mercadolivre" ? mlLoading : shopeeLoading)
                      ? "animate-spin"
                      : ""
                  }`}
                />
                <span>
                  {channel === "mercadolivre"
                    ? "Atualizar Perguntas ML"
                    : "Atualizar Chat Shopee"}
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Feedback Global */}
        {feedback && (
          <div
            className={`px-4 py-2.5 rounded-xl border flex items-center justify-between text-xs ${
              feedback.type === "success"
                ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                : "bg-rose-50 border-rose-200 text-rose-900"
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {feedback.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              )}
              <span>{feedback.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-[11px] underline"
            >
              Fechar
            </button>
          </div>
        )}

        {/* ================================================================ */}
        {/* ABA 1: MERCADO LIVRE                                             */}
        {/* ================================================================ */}
        {channel === "mercadolivre" && (
          <div className="space-y-4">
            {/* Barra de Filtros + Progresso em 1 única linha compacta */}
            <div className="bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-2xs flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={mlSellerFilter}
                  onChange={(e) => setMlSellerFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800"
                >
                  <option value="all">Todas as Lojas ML</option>
                  {(mlData?.accounts ?? []).map((acc) => (
                    <option key={acc.sellerId} value={acc.sellerId}>
                      {acc.accountName}
                    </option>
                  ))}
                </select>

                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
                  <button
                    type="button"
                    onClick={() => setMlStatusFilter("UNANSWERED")}
                    className={`px-2.5 py-1 rounded-md text-xs font-bold transition-colors ${
                      mlStatusFilter === "UNANSWERED"
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Sem Resposta ({liveSummary.totalUnanswered})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMlStatusFilter("ANSWERED")}
                    className={`px-2.5 py-1 rounded-md text-xs font-bold transition-colors ${
                      mlStatusFilter === "ANSWERED"
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Respondidas
                  </button>
                </div>

                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-sky-200 bg-sky-50/70 text-xs font-bold text-sky-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyFreightFilter}
                    onChange={(e) => {
                      setOnlyFreightFilter(e.target.checked);
                      setActiveIdx(0);
                    }}
                    className="rounded border-sky-400 text-sky-700"
                  />
                  <Truck className="w-3.5 h-3.5" />
                  <span>
                    Só Frete / CEP ({liveSummary.totalFreightQuestions})
                  </span>
                </label>

                {mlStatusFilter === "UNANSWERED" && (
                  <label
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                    title="O painel do Mercado Livre exibe apenas perguntas pendentes dos últimos 30 dias. Marque para ver também perguntas antigas (> 30 dias)."
                  >
                    <input
                      type="checkbox"
                      checked={includeOldMl}
                      onChange={(e) => {
                        setIncludeOldMl(e.target.checked);
                        setActiveIdx(0);
                      }}
                      className="rounded border-slate-400 text-slate-800"
                    />
                    <span>
                      Antigas &gt;30d
                      {!includeOldMl && (mlData?.summary.hiddenOldCount ?? 0) > 0
                        ? ` (${mlData?.summary.hiddenOldCount})`
                        : ""}
                    </span>
                  </label>
                )}
              </div>

              {/* Progresso da fila + Anterior / Seguinte */}
              {visibleMlQuestions.length > 0 && (
                <div className="flex items-center gap-2.5">
                  <div className="flex items-center gap-2">
                    <div className="w-20 h-1.5 rounded-full bg-slate-200 overflow-hidden">
                      <div
                        className="h-full bg-sky-600 rounded-full transition-all"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                    <span className="text-xs font-bold text-slate-700 whitespace-nowrap font-mono">
                      {activeIdx + 1}/{visibleMlQuestions.length}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={activeIdx <= 0}
                      onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Anterior</span>
                    </button>
                    <button
                      type="button"
                      disabled={activeIdx >= visibleMlQuestions.length - 1}
                      onClick={() =>
                        setActiveIdx((i) =>
                          Math.min(visibleMlQuestions.length - 1, i + 1)
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold disabled:opacity-40"
                    >
                      <span>Seguinte</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {mlError && (
              <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{mlError}</span>
              </div>
            )}

            {(mlData?.errors ?? []).length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                {mlData!.errors.map((e, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      <strong>{e.accountName}:</strong> {e.message}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {mlLoading ? (
              <div className="bg-white border border-slate-200 rounded-xl p-14 text-center text-xs text-slate-500">
                <Loader2 className="w-6 h-6 animate-spin text-sky-600 mx-auto mb-2" />
                <span>Consultando perguntas oficiais na API do Mercado Livre...</span>
              </div>
            ) : !activeQuestion ? (
              <div className="bg-white border border-slate-200 rounded-xl p-14 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <h3 className="text-sm font-bold text-slate-900">
                  {mlStatusFilter === "UNANSWERED"
                    ? "Nenhuma pergunta pendente no Mercado Livre!"
                    : "Nenhuma pergunta encontrada para os filtros selecionados."}
                </h3>
                <p className="text-xs text-slate-500">
                  Todas as perguntas foram respondidas ou ajuste os filtros acima.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 xl:grid-cols-[310px_minmax(0,1fr)] gap-4 items-start">
                {/* COLUNA ESQUERDA (INBOX ERP): Fila de Perguntas com scroll próprio */}
                <aside className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden xl:sticky xl:top-4">
                  <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-extrabold uppercase tracking-wide text-slate-700">
                        Fila de Perguntas
                      </span>
                      <span className="px-1.5 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-bold font-mono">
                        {visibleMlQuestions.length}
                      </span>
                    </div>
                    {liveSummary.totalOverdue > 0 &&
                      mlStatusFilter === "UNANSWERED" && (
                        <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-bold">
                          {liveSummary.totalOverdue} atrasadas
                        </span>
                      )}
                  </div>

                  <div className="max-h-[340px] xl:max-h-[calc(100vh-230px)] overflow-y-auto divide-y divide-slate-100">
                    {visibleMlQuestions.map((q, idx) => {
                      const isActive = idx === activeIdx;
                      const qKey = q.buyerNickname
                        ? `nick:${q.buyerNickname.toUpperCase()}`
                        : q.buyerId
                        ? `id:${q.buyerId}`
                        : `q:${q.id}`;
                      const known = knownBuyerNames[qKey];
                      const displayBuyer =
                        formatCustomerDisplayForSheet({
                          realOrTypedName: known || q.buyerFirstName || null,
                          nickname: q.buyerNickname || q.buyerName || null,
                        }) || q.itemId;

                      return (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => setActiveIdx(idx)}
                          className={`w-full text-left px-3 py-2.5 transition-colors flex items-start gap-2.5 border-l-4 ${
                            isActive
                              ? "border-l-sky-600 bg-sky-50/80"
                              : "border-l-transparent hover:bg-slate-50"
                          }`}
                        >
                          {q.item.thumbnailUrl ? (
                            <img
                              src={q.item.thumbnailUrl}
                              alt=""
                              className="w-9 h-9 rounded-md border border-slate-200 object-cover shrink-0 mt-0.5"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-md border border-slate-200 bg-slate-100 shrink-0 mt-0.5" />
                          )}

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="text-[11px] font-bold text-slate-900 truncate">
                                {displayBuyer}
                              </span>
                              <span
                                className={`text-[10px] shrink-0 font-semibold ${
                                  q.isOverdue ? "text-rose-600" : "text-slate-400"
                                }`}
                              >
                                {formatRelativeTimePtBr(q.dateCreated)}
                              </span>
                            </div>

                            <p className="text-[11px] text-slate-600 line-clamp-2 leading-snug">
                              {q.text}
                            </p>

                            <div className="flex flex-wrap items-center gap-1 pt-0.5">
                              {q.freightIntent.formattedCep && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 text-[9px] font-bold font-mono">
                                  CEP {q.freightIntent.formattedCep}
                                </span>
                              )}
                              {q.item.sku && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[9px] font-mono font-semibold">
                                  SKU {q.item.sku}
                                </span>
                              )}
                              {q.isOverdue && (
                                <span
                                  className="w-1.5 h-1.5 rounded-full bg-rose-500 ml-auto"
                                  title="Resposta atrasada"
                                />
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </aside>

                {/* COLUNA DIREITA (ÁREA DE ATENDIMENTO AMPLA): Faixa do Anúncio + Pergunta + Cotação + Resposta */}
                <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
                  {/* Faixa Compacta do Anúncio (topo do atendimento) */}
                  <div className="px-5 py-3 bg-slate-50/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      {activeQuestion.item.thumbnailUrl ? (
                        <img
                          src={activeQuestion.item.thumbnailUrl}
                          alt={activeQuestion.item.title}
                          className="w-12 h-12 rounded-lg border border-slate-200 object-cover shrink-0 bg-white"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-lg border border-slate-200 bg-slate-100 shrink-0" />
                      )}

                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          {activeQuestion.item.sku && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-800 font-mono font-bold">
                              SKU {activeQuestion.item.sku}
                            </span>
                          )}
                          <span className="font-mono text-slate-500 font-semibold">
                            {activeQuestion.item.itemId}
                          </span>
                          {activeQuestion.item.shippingModeLabel && (
                            <span className="text-slate-500">
                              • {activeQuestion.item.shippingModeLabel}
                            </span>
                          )}
                        </div>
                        <h3 className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                          {activeQuestion.item.title}
                        </h3>
                      </div>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <div className="text-right">
                        <div className="flex items-baseline justify-end gap-1.5">
                          {activeQuestion.item.promoPriceRs !== null &&
                            activeQuestion.item.basePriceRs !== null && (
                              <span className="text-[11px] line-through text-slate-400 font-mono">
                                {formatBRL(activeQuestion.item.basePriceRs)}
                              </span>
                            )}
                          <strong className="font-mono text-base font-extrabold text-slate-950">
                            {formatBRL(activeQuestion.item.activePriceRs)}
                          </strong>
                        </div>
                        {activeQuestion.item.promoPriceRs !== null && (
                          <span className="block text-[10px] font-bold text-emerald-700">
                            Promoção ativa
                          </span>
                        )}
                      </div>

                      {activeQuestion.item.permalink && (
                        <a
                          href={activeQuestion.item.permalink}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-sky-700 text-[11px] font-bold transition-colors"
                        >
                          <span>Abrir no ML</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Corpo do Atendimento */}
                  <div className="p-5 space-y-4">
                    {/* Cabeçalho do Comprador + Pergunta */}
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="text-xs font-extrabold text-slate-700 font-mono"
                            title="Apelido público retornado pela API do Mercado Livre (a API oculta o nome completo antes da compra por LGPD)"
                          >
                            {activeQuestion.buyerNickname ||
                              activeQuestion.buyerName ||
                              "Comprador ML"}
                          </span>
                          <div className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50/70 px-2 py-0.5">
                            <User className="w-3 h-3 text-sky-700 shrink-0" />
                            <input
                              type="text"
                              value={mlCustomBuyerName}
                              onChange={(e) => handleMlBuyerNameChange(e.target.value)}
                              placeholder="Nome p/ resposta (ex: Rafael)"
                              title="Digite ou cole o nome do cliente (ex: 'Rafael' ou 'Rafael Soares'). Na resposta vai sempre só o 1º nome!"
                              className="bg-transparent text-xs font-semibold text-slate-900 placeholder:text-slate-400 focus:outline-none w-44"
                            />
                            {effectiveMlFirstName && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 text-[10px] font-bold">
                                → {effectiveMlFirstName}
                              </span>
                            )}
                          </div>
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">
                            {activeQuestion.storeName}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 text-[11px]">
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <Clock className="w-3.5 h-3.5" />
                            {formatRelativeTimePtBr(activeQuestion.dateCreated)}
                          </span>
                          {activeQuestion.isOverdue && (
                            <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-bold text-[10px]">
                              Resposta atrasada
                            </span>
                          )}
                          {activeQuestion.freightIntent.isFreightQuestion && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-100 text-sky-900 font-bold text-[10px]">
                              <Truck className="w-3 h-3" />
                              Cotação de Frete
                              {activeQuestion.freightIntent.formattedCep
                                ? ` • CEP ${activeQuestion.freightIntent.formattedCep}`
                                : ""}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="rounded-xl bg-slate-50/90 border border-slate-200/80 px-4 py-3">
                        <p className="text-[15px] font-bold text-slate-950 leading-snug">
                          {activeQuestion.text}
                        </p>
                      </div>
                    </div>

                  {/* Cotador / Gerador de Resposta de Frete (sempre pronto para CEP) */}
                  <FreightQuoteBuilderCard
                    channel="mercadolivre"
                    initialCep={activeQuestion.freightIntent.detectedCep}
                    initialQuantity={activeQuestion.freightIntent.detectedQuantity}
                    initialQuantityUnit={
                      activeQuestion.freightIntent.detectedQuantityUnit ?? null
                    }
                    buyerName={effectiveMlSheetCustomerName}
                    buyerFirstName={effectiveMlFirstName}
                    defaultProductLabel={activeQuestion.item.title}
                    listingPriceRs={activeQuestion.item.activePriceRs}
                    listingItemId={activeQuestion.itemId}
                    questionId={activeQuestion.id}
                    erpProductId={activeQuestion.item.erpProductId}
                    erpWeightGrams={activeQuestion.item.erpWeightGrams}
                    erpWidth={activeQuestion.item.erpWidth}
                    erpHeight={activeQuestion.item.erpHeight}
                    erpDepth={activeQuestion.item.erpDepth}
                    erpDimensionUnit={activeQuestion.item.erpDimensionUnit}
                    erpDimensionsLabel={activeQuestion.item.erpDimensionsLabel}
                    onApplyAnswerText={(txt) => setAnswerText(txt)}
                    onDraftChange={setMlFreightDraft}
                    onQuoteSaved={() => setQuotesRefreshSignal((n) => n + 1)}
                  />

                  {/* Respostas Rápidas */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 mr-1">
                        <Hash className="w-3.5 h-3.5 text-sky-600" />
                        Respostas rápidas:
                      </span>
                      {allTemplates.map((tpl) => {
                        const applyMlTemplate = () =>
                          setAnswerText(
                            interpolateQuickReplyTemplate(tpl.body, {
                              buyerFirstName: effectiveMlFirstName,
                              quantity:
                                mlFreightDraft?.quantity ??
                                activeQuestion.freightIntent.detectedQuantity ??
                                1,
                              productLabel:
                                mlFreightDraft?.productLabel ||
                                extractDefaultQuoteProductLabel(activeQuestion.item.title),
                              cep:
                                mlFreightDraft?.cep ||
                                activeQuestion.freightIntent.detectedCep,
                              uf: mlFreightDraft?.uf ?? null,
                              city: mlFreightDraft?.city ?? null,
                              freightPriceRs:
                                mlFreightDraft && mlFreightDraft.freightPriceRs > 0
                                  ? mlFreightDraft.freightPriceRs
                                  : null,
                              deliveryBusinessDays:
                                mlFreightDraft?.deliveryBusinessDays ?? null,
                              quoteCode: mlFreightDraft?.quoteCode ?? null,
                            })
                          );

                        if (tpl.isDefault) {
                          return (
                            <button
                              key={tpl.id}
                              type="button"
                              onClick={applyMlTemplate}
                              className="px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-900 text-[11px] font-semibold transition-colors"
                            >
                              {tpl.title}
                            </button>
                          );
                        }

                        return (
                          <div
                            key={tpl.id}
                            className="inline-flex items-center rounded-lg bg-sky-50 border border-sky-200 overflow-hidden"
                          >
                            <button
                              type="button"
                              onClick={applyMlTemplate}
                              className="px-2.5 py-1 hover:bg-sky-100 text-sky-900 text-[11px] font-semibold transition-colors"
                            >
                              {tpl.title}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleStartEditCustomTemplate(tpl)}
                              title={`Editar modelo "${tpl.title}"`}
                              aria-label={`Editar modelo ${tpl.title}`}
                              className="px-1.5 py-1 text-sky-700 hover:bg-sky-200/70 hover:text-sky-950 border-l border-sky-200 transition-colors"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteCustomTemplate(tpl)}
                              title={`Excluir modelo "${tpl.title}"`}
                              aria-label={`Excluir modelo ${tpl.title}`}
                              className="px-1.5 py-1 text-rose-600 hover:bg-rose-100 hover:text-rose-800 border-l border-sky-200 transition-colors"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => {
                          if (addingTemplate && !editingTemplateId) {
                            handleCancelTemplateEditor();
                          } else {
                            setEditingTemplateId(null);
                            setNewTplTitle("");
                            setNewTplBody("");
                            setAddingTemplate(true);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-dashed border-slate-300 text-slate-600 hover:bg-slate-50 text-[11px] font-semibold"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Novo modelo</span>
                      </button>
                    </div>

                    {addingTemplate && (
                      <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-slate-700">
                            {editingTemplateId
                              ? "Editar modelo personalizado"
                              : "Novo modelo personalizado"}
                          </span>
                          <span className="text-[10px] text-slate-500">
                            Variáveis: {"{saudacao}"}, {"{nome}"}, {"{quantidade}"},{" "}
                            {"{modulo_ou_modulos}"}, {"{produto}"}, {"{cep}"}, {"{cidade}"},{" "}
                            {"{uf}"}, {"{valor_frete}"}, {"{prazo}"}, {"{cotacao_sufixo}"}
                          </span>
                        </div>
                        <input
                          type="text"
                          value={newTplTitle}
                          onChange={(e) => setNewTplTitle(e.target.value)}
                          placeholder="Título do modelo (ex: Prazo Instalação)"
                          className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                        <textarea
                          rows={4}
                          value={newTplBody}
                          onChange={(e) => setNewTplBody(e.target.value)}
                          placeholder="Texto da resposta (use as variáveis acima para preencher automaticamente)..."
                          className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={handleCancelTemplateEditor}
                            className="px-2.5 py-1 rounded text-xs text-slate-600 hover:bg-slate-200/60"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            onClick={handleSaveCustomTemplate}
                            className="px-3 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold"
                          >
                            {editingTemplateId ? "Salvar Alterações" : "Salvar Modelo"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Caixa de Resposta + Envio Oficial ML */}
                  <div className="space-y-2 pt-2 border-t border-slate-100">
                    <textarea
                      rows={8}
                      maxLength={2000}
                      disabled={activeQuestion.status === "ANSWERED"}
                      value={answerText}
                      onChange={(e) => {
                        setAnswerText(e.target.value);
                        setConfirmSendMode(null);
                        setSendAnswerError(null);
                      }}
                      placeholder="Escreva a resposta para o comprador ou clique em 'Montar Resposta de Frete' acima..."
                      className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-600 disabled:bg-slate-50"
                    />

                    {sendAnswerError && (
                      <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 flex items-start justify-between gap-2 text-xs text-rose-900">
                        <div className="flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                          <div className="space-y-0.5">
                            <strong className="font-bold block">
                              Não foi possível enviar a resposta ao Mercado Livre
                            </strong>
                            <span>{sendAnswerError}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSendAnswerError(null)}
                          className="text-[11px] font-semibold underline shrink-0"
                        >
                          Fechar
                        </button>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-mono text-slate-500">
                        {answerText.length} / 2000 caracteres
                      </span>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyText(answerText)}
                          disabled={!answerText.trim()}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 disabled:opacity-40"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copiar</span>
                        </button>

                        {activeQuestion.status === "UNANSWERED" &&
                          (!confirmSendMode ? (
                            <>
                              <button
                                type="button"
                                disabled={!answerText.trim() || sendingAnswer}
                                onClick={() => setConfirmSendMode("send_only")}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-sky-300 bg-white hover:bg-sky-50 text-sky-900 text-xs font-bold disabled:opacity-40 transition-colors"
                              >
                                <Send className="w-3.5 h-3.5" />
                                <span>Enviar ao ML (Sem Planilha)</span>
                              </button>
                              <button
                                type="button"
                                disabled={!answerText.trim() || sendingAnswer}
                                onClick={() => setConfirmSendMode("send_and_save")}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-xs disabled:opacity-40 transition-colors"
                              >
                                <FileSpreadsheet className="w-3.5 h-3.5" />
                                <span>Enviar ao ML + Salvar na Planilha</span>
                              </button>
                            </>
                          ) : (
                            <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-300">
                              <span className="text-[11px] font-bold text-amber-950">
                                {confirmSendMode === "send_and_save"
                                  ? "Confirmar envio ao ML + salvar na planilha?"
                                  : "Confirmar envio ao ML (sem salvar na planilha)?"}
                              </span>
                              <button
                                type="button"
                                disabled={sendingAnswer}
                                onClick={() =>
                                  void handleSendAnswerToMl(
                                    confirmSendMode === "send_and_save"
                                  )
                                }
                                className="px-3 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1"
                              >
                                {sendingAnswer ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Send className="w-3 h-3" />
                                )}
                                <span>
                                  {confirmSendMode === "send_and_save"
                                    ? "Sim, Enviar + Salvar"
                                    : "Sim, Enviar"}
                                </span>
                              </button>
                              <button
                                type="button"
                                disabled={sendingAnswer}
                                onClick={() => setConfirmSendMode(null)}
                                className="px-2 py-1 rounded bg-white border border-slate-300 text-slate-700 text-xs font-semibold"
                              >
                                Cancelar
                              </button>
                            </div>
                          ))}
                      </div>
                    </div>
                  </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* ABA 2: SHOPEE (100% ISOLADA DO MERCADO LIVRE)                    */}
        {/* ================================================================ */}
        {channel === "shopee" && (
          <div className="space-y-4">
            {shopeeError && (
              <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{shopeeError}</span>
              </div>
            )}

            <div className="bg-white border border-orange-200 rounded-xl p-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 text-xs">
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-[#EE4D2D] text-white font-black text-[10px]">
                    SHOPEE CHAT
                  </span>
                  <strong className="text-slate-900">
                    {shopeeData?.chatApiAvailable
                      ? "Chat API V2 Conectada"
                      : "Atendimento Pré-Venda Shopee"}
                  </strong>
                </div>
                <p className="text-slate-600">
                  {shopeeLoading
                    ? "Verificando conexão com a Chat API V2 da Shopee..."
                    : shopeeData?.statusMessage ||
                      "Na Shopee, dúvidas pré-venda chegam pelo Seller Chat."}
                </p>
              </div>
              <a
                href="https://seller.shopee.com.br/webchat/conversations"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#EE4D2D] hover:bg-[#D73211] text-white text-xs font-bold shrink-0"
              >
                <span>Abrir Chat Shopee</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>

            {/* Conversas Shopee (quando Chat API V2 estiver liberada) */}
            {shopeeData && shopeeData.conversations.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-2">
                <h3 className="text-xs font-bold text-slate-900">
                  Conversas Não Lidas na Shopee ({shopeeData.conversations.length})
                </h3>
                <div className="divide-y divide-slate-100">
                  {shopeeData.conversations.map((conv) => (
                    <div
                      key={conv.conversationId}
                      className="py-2.5 flex items-start justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="font-bold text-slate-900">
                          {conv.buyerName}{" "}
                          <span className="text-[10px] font-normal text-slate-500">
                            ({conv.storeName})
                          </span>
                        </div>
                        <p className="text-slate-700">{conv.lastMessageText}</p>
                      </div>
                      {conv.freightIntent.formattedCep && (
                        <span className="px-2 py-0.5 rounded bg-sky-100 text-sky-900 font-mono text-[10px] font-bold shrink-0">
                          CEP {conv.freightIntent.formattedCep}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Gerador de Cotação de Frete + Respostas Rápidas dedicado para Shopee */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  Gerador de Resposta de Frete &amp; Atendimento — Shopee
                </h3>
                <input
                  type="text"
                  value={shopeeBuyerName}
                  onChange={(e) => setShopeeBuyerName(e.target.value)}
                  placeholder="Nome do comprador (opcional)"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs w-56"
                />
              </div>

              <FreightQuoteBuilderCard
                channel="shopee"
                buyerName={shopeeBuyerName}
                buyerFirstName={extractBuyerFirstName(shopeeBuyerName)}
                defaultProductLabel=""
                onApplyAnswerText={(txt) => setShopeeDraftText(txt)}
                onDraftChange={setShopeeFreightDraft}
                onQuoteSaved={() => setQuotesRefreshSignal((n) => n + 1)}
              />

              <div className="flex flex-wrap items-center gap-1.5">
                {allTemplates.map((tpl) => {
                  const applyShopeeTemplate = () =>
                    setShopeeDraftText(
                      interpolateQuickReplyTemplate(tpl.body, {
                        buyerFirstName: extractBuyerFirstName(shopeeBuyerName),
                        quantity: shopeeFreightDraft?.quantity ?? 1,
                        productLabel: shopeeFreightDraft?.productLabel ?? "",
                        cep: shopeeFreightDraft?.cep ?? null,
                        uf: shopeeFreightDraft?.uf ?? null,
                        city: shopeeFreightDraft?.city ?? null,
                        freightPriceRs:
                          shopeeFreightDraft && shopeeFreightDraft.freightPriceRs > 0
                            ? shopeeFreightDraft.freightPriceRs
                            : null,
                        deliveryBusinessDays:
                          shopeeFreightDraft?.deliveryBusinessDays ?? null,
                        quoteCode: shopeeFreightDraft?.quoteCode ?? null,
                      })
                    );

                  if (tpl.isDefault) {
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={applyShopeeTemplate}
                        className="px-2.5 py-1 rounded-lg bg-orange-50 hover:bg-orange-100 border border-orange-200 text-orange-950 text-[11px] font-semibold"
                      >
                        {tpl.title}
                      </button>
                    );
                  }

                  return (
                    <div
                      key={tpl.id}
                      className="inline-flex items-center rounded-lg bg-orange-50 border border-orange-200 overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={applyShopeeTemplate}
                        className="px-2.5 py-1 hover:bg-orange-100 text-orange-950 text-[11px] font-semibold"
                      >
                        {tpl.title}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCustomTemplate(tpl)}
                        title={`Excluir modelo "${tpl.title}"`}
                        aria-label={`Excluir modelo ${tpl.title}`}
                        className="px-1.5 py-1 text-rose-600 hover:bg-rose-100 hover:text-rose-800 border-l border-orange-200 transition-colors"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>

              <textarea
                rows={8}
                value={shopeeDraftText}
                onChange={(e) => setShopeeDraftText(e.target.value)}
                placeholder="Resposta gerada para colar no Chat da Shopee..."
                className="w-full rounded-xl border border-slate-300 p-3 text-sm text-slate-900"
              />

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={!shopeeDraftText.trim()}
                  onClick={() => void handleCopyText(shopeeDraftText)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#EE4D2D] hover:bg-[#D73211] text-white text-xs font-bold disabled:opacity-40"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copiar Resposta para Chat Shopee</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* ABA 3: PLANILHA DE COTAÇÕES (HISTÓRICO 16 COLUNAS + EXPORT CSV)  */}
        {/* ================================================================ */}
        {channel === "planilha" && (
          <FreightQuotesSheetTab refreshSignal={quotesRefreshSignal} />
        )}
      </main>
    </div>
  );
}
