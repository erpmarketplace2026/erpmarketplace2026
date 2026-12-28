"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Link2,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import {
  apiConfirmOrRejectCodeLink,
  apiGetCodeLinksWorkspace,
  apiImportCodeLinksSpreadsheet,
  buildDeParaCsvTemplate,
  formatDateTimePtBr,
  type PricingPermissionsDto,
} from "@/lib/pricing/pricing-client";

interface CodeLinksDeParaTabProps {
  permissions: PricingPermissionsDto;
  onLinksChanged: () => void;
}

const MATCH_REASON_LABELS: Record<string, string> = {
  exact_sku: "SKU idêntico",
  ean: "EAN / GTIN igual",
  similar_code: "Código semelhante",
  similar_title: "Nome semelhante",
  spreadsheet_import: "Planilha importada",
  existing_erp_link: "Vínculo ERP existente",
  manual: "Vínculo manual",
};

const SYSTEM_LABELS: Record<string, string> = {
  protheus: "Código Protheus",
  mercadolivre_sku: "SKU Mercado Livre",
  shopee_sku: "SKU Shopee",
};

export function CodeLinksDeParaTab({
  permissions,
  onLinksChanged,
}: CodeLinksDeParaTabProps) {
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [workspace, setWorkspace] = useState<Awaited<
    ReturnType<typeof apiGetCodeLinksWorkspace>
  > | null>(null);

  // Formulário de vínculo manual direto
  const [manualProductId, setManualProductId] = useState<string>("");
  const [manualSystem, setManualSystem] = useState<
    "protheus" | "mercadolivre_sku" | "shopee_sku"
  >("protheus");
  const [manualSellerId, setManualSellerId] = useState<string>("");
  const [manualCode, setManualCode] = useState<string>("");

  // Importação de planilha em 2 etapas (1. Preview obrigatório -> 2. Commit explícito)
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<
    Awaited<ReturnType<typeof apiImportCodeLinksSpreadsheet>>["preview"] | null
  >(null);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiGetCodeLinksWorkspace();
      setWorkspace(data);
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Erro ao carregar painel de vínculos De-Para.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const handleConfirmOrRejectSuggestion = async (
    action: "confirm" | "reject",
    s: NonNullable<typeof workspace>["suggestions"][number]
  ) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiConfirmOrRejectCodeLink({
        action,
        internalProductId: s.internalProductId,
        externalSystem: s.externalSystem,
        sellerId: s.sellerId,
        externalCode: s.externalCode,
        canonicalListingKey: s.canonicalListingKey,
        matchReason: s.matchReason,
      });
      setFeedback({ type: "success", text: res.message });
      await loadWorkspace();
      onLinksChanged();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao processar vínculo.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleManualConfirmSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualProductId || !manualCode.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiConfirmOrRejectCodeLink({
        action: "confirm",
        internalProductId: manualProductId,
        externalSystem: manualSystem,
        sellerId: manualSystem === "protheus" ? "" : manualSellerId.trim(),
        externalCode: manualCode.trim(),
        matchReason: "manual",
      });
      setManualCode("");
      setFeedback({ type: "success", text: res.message });
      await loadWorkspace();
      onLinksChanged();
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Não foi possível confirmar o vínculo manual.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadCsvTemplate = () => {
    const csv = buildDeParaCsvTemplate();
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "modelo-de-para-precificacao.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePreviewSpreadsheet = async (file: File) => {
    setImportFile(file);
    setImportPreview(null);
    setFeedback(null);
    setBusy(true);
    try {
      const res = await apiImportCodeLinksSpreadsheet({
        file,
        mode: "preview",
      });
      setImportPreview(res.preview);
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Falha ao pré-visualizar planilha De-Para.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCommitSpreadsheet = async () => {
    if (!importFile || !importPreview) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiImportCodeLinksSpreadsheet({
        file: importFile,
        mode: "commit",
      });
      setFeedback({
        type: "success",
        text: `Importação concluída e auditada: ${res.committedCount} vínculo(s) confirmado(s) com sucesso!`,
      });
      setImportFile(null);
      setImportPreview(null);
      await loadWorkspace();
      onLinksChanged();
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Falha ao gravar importação da planilha.",
      });
    } finally {
      setBusy(false);
    }
  };

  if (loading && !workspace) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
        <div className="inline-flex items-center gap-2 font-semibold">
          <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
          <span>Carregando correspondências De-Para e sugestões...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {feedback && (
        <div
          className={`rounded-xl border p-3 text-xs flex items-start gap-2 ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-900"
          }`}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          )}
          <span className="font-semibold">{feedback.text}</span>
        </div>
      )}

      {/* Bloco 1: Sugestões Automáticas (NUNCA confirmadas automaticamente) */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-amber-500" />
              <span>
                Sugestões de Vínculo Aguardando Confirmação Manual (
                {workspace?.suggestions.length ?? 0})
              </span>
            </h3>
            <p className="text-xs text-slate-500">
              Nenhuma sugestão é confirmada automaticamente para evitar custo e margem
              errados em silêncio.
            </p>
          </div>
          <button
            type="button"
            onClick={loadWorkspace}
            disabled={loading || busy}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Recarregar</span>
          </button>
        </div>

        {!workspace || workspace.suggestions.length === 0 ? (
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-600">
            Não há sugestões automáticas pendentes no momento.
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 text-slate-700 text-[10px] font-bold uppercase">
                  <th className="px-3 py-2 text-left">Sistema / Código Externo</th>
                  <th className="px-3 py-2 text-left">Produto Interno ERP</th>
                  <th className="px-3 py-2 text-left">Critério &amp; Confiança</th>
                  <th className="px-3 py-2 text-right">Confirmação Manual</th>
                </tr>
              </thead>
              <tbody>
                {workspace.suggestions.map((sug, idx) => (
                  <tr
                    key={`${sug.externalSystem}-${sug.externalCode}-${sug.internalProductId}-${idx}`}
                    className="border-t border-slate-200"
                  >
                    <td className="px-3 py-2">
                      <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 mr-1.5">
                        {SYSTEM_LABELS[sug.externalSystem] || sug.externalSystem}
                      </span>
                      <strong className="font-mono text-slate-900">
                        {sug.externalCode}
                      </strong>
                      {sug.sellerId && (
                        <span className="text-[10px] text-slate-500 ml-1">
                          (Loja #{sug.sellerId})
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <strong className="font-mono text-emerald-800">
                        {sug.internalProductSku}
                      </strong>{" "}
                      — <span className="text-slate-800">{sug.internalProductName}</span>
                    </td>
                    <td className="px-3 py-2">
                      <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-900 text-[10px] font-bold">
                        {MATCH_REASON_LABELS[sug.matchReason] || sug.matchReason} •{" "}
                        {sug.confidenceScore}%
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {permissions.canDraft ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              handleConfirmOrRejectSuggestion("confirm", sug)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold"
                          >
                            <Check className="w-3 h-3" />
                            <span>Confirmar</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              handleConfirmOrRejectSuggestion("reject", sug)
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-rose-50 hover:text-rose-700 text-[11px] font-semibold"
                          >
                            <X className="w-3 h-3" />
                            <span>Rejeitar</span>
                          </button>
                        </div>
                      ) : (
                        <span className="text-[10px] text-slate-400">
                          Somente leitura
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Bloco 2: Vínculo Manual + Importação em Massa por Planilha (.xlsx / .csv) */}
      {permissions.canDraft && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Vínculo Manual Unitário */}
          <form
            onSubmit={handleManualConfirmSubmit}
            className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3"
          >
            <h3 className="text-xs font-bold uppercase text-slate-900 flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-sky-600" />
              <span>Criar Vínculo Manual Direto (Produto ERP ↔ Código Externo)</span>
            </h3>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Produto Interno do ERP (Centro do De-Para)
              </label>
              <select
                value={manualProductId}
                onChange={(e) => setManualProductId(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900"
              >
                <option value="">Selecione um produto interno...</option>
                {(workspace?.unlinkedProducts ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    [Sem vínculo] {p.sku} — {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Sistema Externo
                </label>
                <select
                  value={manualSystem}
                  onChange={(e) =>
                    setManualSystem(
                      e.target.value as
                        | "protheus"
                        | "mercadolivre_sku"
                        | "shopee_sku"
                    )
                  }
                  className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-semibold text-slate-900"
                >
                  <option value="protheus">Protheus</option>
                  <option value="mercadolivre_sku">SKU Mercado Livre</option>
                  <option value="shopee_sku">SKU Shopee</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Código Externo / SKU
                </label>
                <input
                  type="text"
                  required
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  placeholder="Ex: PRT-00129"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Seller/Shop ID (Opcional)
                </label>
                <input
                  type="text"
                  disabled={manualSystem === "protheus"}
                  value={manualSystem === "protheus" ? "" : manualSellerId}
                  onChange={(e) => setManualSellerId(e.target.value)}
                  placeholder="Todas da org"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono text-slate-900 disabled:bg-slate-100"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy || !manualProductId || !manualCode.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Confirmar Vínculo Manual</span>
              </button>
            </div>
          </form>

          {/* Importação em Massa por Planilha */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase text-slate-900 flex items-center gap-1.5">
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                <span>Importação em Massa (.csv ou .xlsx — máx. 2 MB / 2.000 linhas)</span>
              </h3>
              <button
                type="button"
                onClick={handleDownloadCsvTemplate}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-700 hover:underline"
              >
                <Download className="w-3 h-3" />
                <span>Baixar Modelo .CSV</span>
              </button>
            </div>

            <p className="text-xs text-slate-500">
              Colunas aceitas:{" "}
              <code>sku_interno;codigo_protheus;sku_ml;sku_shopee;seller_id</code>. O
              sistema executa obrigatoriamente a pré-visualização e detecta conflitos
              antes de gravar.
            </p>

            <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-300 hover:border-sky-500 bg-slate-50 hover:bg-sky-50/40 rounded-xl p-4 cursor-pointer transition text-xs font-bold text-slate-700">
              <Upload className="w-4 h-4 text-sky-600" />
              <span>
                {importFile
                  ? `Arquivo carregado: ${importFile.name} (clique para trocar)`
                  : "Selecionar planilha .CSV ou .XLSX para Pré-Visualizar"}
              </span>
              <input
                type="file"
                accept=".csv,.xlsx,.tsv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handlePreviewSpreadsheet(f);
                }}
              />
            </label>

            {importPreview && (
              <div className="space-y-2.5 pt-1">
                <div className="grid grid-cols-4 gap-2 text-center text-[11px]">
                  <div className="p-2 rounded bg-emerald-50 border border-emerald-200 text-emerald-900">
                    <strong className="block text-sm font-black">
                      {importPreview.readyCount}
                    </strong>
                    <span>Prontos</span>
                  </div>
                  <div className="p-2 rounded bg-slate-100 border border-slate-200 text-slate-700">
                    <strong className="block text-sm font-black">
                      {importPreview.alreadyLinkedCount}
                    </strong>
                    <span>Já iguais</span>
                  </div>
                  <div className="p-2 rounded bg-rose-50 border border-rose-200 text-rose-900">
                    <strong className="block text-sm font-black">
                      {importPreview.conflictCount}
                    </strong>
                    <span>Conflitos</span>
                  </div>
                  <div className="p-2 rounded bg-amber-50 border border-amber-200 text-amber-900">
                    <strong className="block text-sm font-black">
                      {importPreview.invalidCount}
                    </strong>
                    <span>Inválidos</span>
                  </div>
                </div>

                <div className="max-h-44 overflow-y-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-[11px] border-collapse">
                    <thead>
                      <tr className="bg-slate-100 text-slate-700 font-bold sticky top-0">
                        <th className="px-2 py-1 text-left">Linha</th>
                        <th className="px-2 py-1 text-left">SKU ERP</th>
                        <th className="px-2 py-1 text-left">Código Externo</th>
                        <th className="px-2 py-1 text-left">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {importPreview.items.slice(0, 80).map((it, i) => (
                        <tr
                          key={i}
                          className={`border-t border-slate-200 ${
                            it.status === "conflict"
                              ? "bg-rose-50 text-rose-900 font-semibold"
                              : it.status === "invalid"
                              ? "bg-amber-50 text-amber-900"
                              : ""
                          }`}
                        >
                          <td className="px-2 py-1 font-mono">#{it.rowNumber}</td>
                          <td className="px-2 py-1 font-mono">{it.internalSkuInput}</td>
                          <td className="px-2 py-1 font-mono">
                            {it.externalSystem}: {it.externalCode}
                          </td>
                          <td className="px-2 py-1">{it.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {importPreview.conflictCount > 0 ? (
                  <div className="bg-rose-50 border border-rose-300 rounded-lg p-2.5 text-[11px] text-rose-900 flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Corrija os {importPreview.conflictCount} conflito(s) na planilha
                      antes de confirmar a importação.
                    </span>
                  </div>
                ) : (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={busy || importPreview.readyCount === 0}
                      onClick={handleCommitSpreadsheet}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>
                        Confirmar Importação ({importPreview.readyCount} vínculos)
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Bloco 3: Fila de Pendências (Anúncios sem Produto Vinculado) e Vínculos Confirmados */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-2.5">
          <h3 className="text-xs font-bold uppercase text-slate-900">
            Fila de Anúncios sem Produto ERP Vinculado (
            {workspace?.pendingListings.length ?? 0})
          </h3>
          <p className="text-[11px] text-slate-500">
            Enquanto não vinculados, podem ser simulados com custo/IPI manuais.
          </p>
          <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 text-slate-700 text-[10px] font-bold uppercase sticky top-0">
                  <th className="px-2.5 py-1.5 text-left">Canal / Loja</th>
                  <th className="px-2.5 py-1.5 text-left">ID / SKU</th>
                  <th className="px-2.5 py-1.5 text-left">Título</th>
                </tr>
              </thead>
              <tbody>
                {(workspace?.pendingListings ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={3} className="p-4 text-center text-slate-500">
                      Todos os anúncios ativos possuem produto interno vinculado!
                    </td>
                  </tr>
                ) : (
                  (workspace?.pendingListings ?? []).map((pl) => (
                    <tr
                      key={pl.canonicalListingKey}
                      className="border-t border-slate-200"
                    >
                      <td className="px-2.5 py-1.5 whitespace-nowrap">
                        <span className="font-bold">
                          {pl.platform === "mercadolivre" ? "ML" : "Shopee"}
                        </span>{" "}
                        <span className="text-slate-500 text-[11px]">
                          ({pl.storeName})
                        </span>
                      </td>
                      <td className="px-2.5 py-1.5 font-mono text-[11px]">
                        {pl.externalItemId}
                        {pl.sku ? ` • ${pl.sku}` : ""}
                      </td>
                      <td className="px-2.5 py-1.5 truncate max-w-[210px]">
                        {pl.title}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-2.5">
          <h3 className="text-xs font-bold uppercase text-slate-900">
            Vínculos De-Para Registrados ({workspace?.links.length ?? 0})
          </h3>
          <p className="text-[11px] text-slate-500">
            Histórico auditado de correspondências confirmadas ou rejeitadas.
          </p>
          <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 text-slate-700 text-[10px] font-bold uppercase sticky top-0">
                  <th className="px-2.5 py-1.5 text-left">Código Externo</th>
                  <th className="px-2.5 py-1.5 text-left">Produto ERP</th>
                  <th className="px-2.5 py-1.5 text-left">Status / Data</th>
                </tr>
              </thead>
              <tbody>
                {(workspace?.links ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={3} className="p-4 text-center text-slate-500">
                      Nenhum vínculo De-Para confirmado ainda.
                    </td>
                  </tr>
                ) : (
                  (workspace?.links ?? []).map((lk) => (
                    <tr key={lk.id} className="border-t border-slate-200">
                      <td className="px-2.5 py-1.5">
                        <span className="text-[10px] font-bold text-slate-500 block">
                          {SYSTEM_LABELS[lk.external_system] || lk.external_system}
                        </span>
                        <strong className="font-mono text-slate-900">
                          {lk.external_code}
                        </strong>
                      </td>
                      <td className="px-2.5 py-1.5">
                        <strong className="font-mono text-emerald-800">
                          {lk.internal_product_sku || "SKU"}
                        </strong>
                        <span className="block text-[11px] text-slate-600 truncate max-w-[180px]">
                          {lk.internal_product_name || ""}
                        </span>
                      </td>
                      <td className="px-2.5 py-1.5 whitespace-nowrap">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            lk.link_status === "confirmed"
                              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                              : "bg-slate-100 text-slate-600 border border-slate-200"
                          }`}
                        >
                          {lk.link_status === "confirmed"
                            ? "Confirmado"
                            : lk.link_status}
                        </span>
                        <span className="block text-[10px] text-slate-500 mt-0.5">
                          {formatDateTimePtBr(lk.confirmed_at || lk.updated_at)}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
