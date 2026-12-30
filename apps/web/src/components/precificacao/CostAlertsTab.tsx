"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  BellRing,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  Loader2,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
  XCircle,
} from "lucide-react";

export interface CostAlertRowDto {
  id: string;
  messageId: string;
  numeroNf: string;
  fornecedor: string;
  codigoMaterial: string;
  descricao: string;
  unidade: string | null;
  ncm: string | null;
  quantidadeTotal: number | null;
  valorTotalNf: number | null;
  produtoId: string | null;
  produtoErp: {
    id: string;
    code: string;
    sku: string;
    name: string;
  } | null;
  custoAnterior: number | null;
  ipiAnterior: number | null;
  custoNovo: number;
  ipiNovo: number;
  custoFinalAnterior: number | null;
  custoFinalNovo: number;
  variacaoPercentual: number | null;
  tipo: "alteracao_custo" | "nao_cadastrado";
  status: "pendente" | "aprovado" | "ignorado";
  reviewedAt: string | null;
  createdAt: string;
}

interface ErpProductLiteOption {
  id: string;
  code: string;
  sku: string;
  name: string;
}

interface CostAlertsTabProps {
  onPendingCountChange?: (count: number) => void;
  onCostApproved?: () => void;
}

function fmtMoney(val: number | null | undefined, maxDecimals = 4): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return val.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDecimals,
  });
}

function fmtPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `${val.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "—";
  return new Date(ts).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function CostAlertsTab({
  onPendingCountChange,
  onCostApproved,
}: CostAlertsTabProps) {
  const [statusFilter, setStatusFilter] = useState<
    "pendente" | "aprovado" | "ignorado" | "all"
  >("pendente");
  const [searchInput, setSearchInput] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");

  const [loading, setLoading] = useState<boolean>(true);
  const [migrationPending, setMigrationPending] = useState<boolean>(false);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [alerts, setAlerts] = useState<CostAlertRowDto[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [erpOptions, setErpOptions] = useState<ErpProductLiteOption[]>([]);
  const [selectedProdByAlertId, setSelectedProdByAlertId] = useState<
    Record<string, string>
  >({});

  const [actingId, setActingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchInput.trim()), 280);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadAlerts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sp = new URLSearchParams();
      sp.set("status", statusFilter);
      if (debouncedSearch) sp.set("q", debouncedSearch);

      const res = await fetch(`/api/pricing/cost-alerts?${sp.toString()}`, {
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || "Falha ao carregar alertas de custo.");
      }

      const nextPending = Number(json.pendingCount ?? 0);
      setMigrationPending(Boolean(json.migrationPending));
      setPendingCount(nextPending);
      setAlerts(json.alerts ?? []);
      onPendingCountChange?.(nextPending);

      // Se houver itens não cadastrados pendentes, carrega lista leve de produtos ERP para permitir vínculo rápido
      const hasUnlinkedPending = (json.alerts ?? []).some(
        (a: CostAlertRowDto) => !a.produtoId && a.status === "pendente"
      );
      if (hasUnlinkedPending && erpOptions.length === 0) {
        fetch("/api/perguntas/erp-products", { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .then((pJson) => {
            if (pJson?.products) {
              setErpOptions(pJson.products);
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Erro ao consultar alertas de custo."
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter, debouncedSearch, onPendingCountChange, erpOptions.length]);

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts]);

  const handleReview = async (
    row: CostAlertRowDto,
    action: "approve" | "ignore"
  ) => {
    setActingId(row.id);
    setFeedback(null);
    try {
      const chosenProdId =
        row.produtoId || selectedProdByAlertId[row.id] || null;
      const res = await fetch(
        `/api/pricing/cost-alerts/${encodeURIComponent(row.id)}/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            produtoId: chosenProdId,
          }),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || "Não foi possível processar este alerta.");
      }

      setFeedback({ type: "success", message: json.message });
      await loadAlerts();
      if (action === "approve") {
        onCostApproved?.();
      }
    } catch (err) {
      setFeedback({
        type: "error",
        message:
          err instanceof Error
            ? err.message
            : "Erro ao atualizar status do alerta.",
      });
    } finally {
      setActingId(null);
    }
  };

  return (
    <div className="space-y-3">
      {/* Barra de Filtros e Busca */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => setStatusFilter("pendente")}
              className={`px-3 py-1.5 rounded-md text-xs font-bold flex items-center gap-1.5 transition ${
                statusFilter === "pendente"
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <span>Pendentes</span>
              {pendingCount > 0 && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                    statusFilter === "pendente"
                      ? "bg-rose-500 text-white"
                      : "bg-rose-100 text-rose-800"
                  }`}
                >
                  {pendingCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter("aprovado")}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition ${
                statusFilter === "aprovado"
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Aprovados
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter("ignorado")}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition ${
                statusFilter === "ignorado"
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Ignorados
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter("all")}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition ${
                statusFilter === "all"
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Todos
            </button>
          </div>

          <div className="relative min-w-[260px] flex-1 sm:flex-initial">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Buscar por código, descrição, NF ou fornecedor..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-600"
            />
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-slate-500 hidden xl:inline">
            Tolerância automática: ignora diferenças ≤ R$ 0,01 ou &lt; 0,5%
          </span>
          <button
            type="button"
            onClick={() => void loadAlerts()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Atualizar</span>
          </button>
        </div>
      </div>

      {/* Aviso de Migration Pendente */}
      {migrationPending && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 flex items-start gap-3 text-xs text-amber-950">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <strong className="font-bold block">
              Migration SQL pendente no Supabase
            </strong>
            <p>
              Execute o arquivo{" "}
              <code className="font-mono bg-amber-100 px-1.5 py-0.5 rounded">
                supabase/migrations/20261230100000_create_boletim_alertas_custo.sql
              </code>{" "}
              no SQL Editor do Supabase para ativar o armazenamento de Boletins de Entrada e Alertas de Custo.
            </p>
          </div>
        </div>
      )}

      {/* Feedback de Ação */}
      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-xl border flex items-center justify-between gap-2 text-xs font-semibold ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          <div className="flex items-center gap-2">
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
            className="text-[11px] underline shrink-0"
          >
            Fechar
          </button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-xs text-rose-800">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Tabela White Mode ERP */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-900 text-slate-100 text-[10px] font-bold uppercase tracking-wider">
                <th className="px-3 py-2.5">Data / NF / Fornecedor</th>
                <th className="px-3 py-2.5">Código Material / Produto</th>
                <th className="px-3 py-2.5 text-right">Qtd. / Total NF</th>
                <th className="px-3 py-2.5 text-right">Custo s/ IPI (Ant. → Novo)</th>
                <th className="px-3 py-2.5 text-right">IPI (Ant. → Novo)</th>
                <th className="px-3 py-2.5 text-right">Custo Final c/ IPI</th>
                <th className="px-3 py-2.5 text-right">Ações de Revisão</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {loading && alerts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-14 text-center text-xs text-slate-500">
                    <div className="inline-flex items-center gap-2 font-semibold">
                      <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
                      <span>Carregando alertas do Boletim de Entrada...</span>
                    </div>
                  </td>
                </tr>
              ) : alerts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-14 text-center">
                    <div className="max-w-md mx-auto space-y-1.5 px-4">
                      <BellRing className="w-8 h-8 text-emerald-500 mx-auto mb-1" />
                      <div className="text-sm font-bold text-slate-800">
                        {statusFilter === "pendente"
                          ? "Nenhum alerta de custo pendente de revisão!"
                          : "Nenhum registro encontrado para este filtro."}
                      </div>
                      <p className="text-xs text-slate-500">
                        Assim que o Google Apps Script enviar novos Boletins de Entrada com variação relevante de custo/IPI ou código novo, eles aparecerão aqui sem alterar seus preços automaticamente.
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                alerts.map((row) => {
                  const isActing = actingId === row.id;
                  const isIncrease =
                    row.variacaoPercentual != null && row.variacaoPercentual > 0;
                  const isDecrease =
                    row.variacaoPercentual != null && row.variacaoPercentual < 0;

                  return (
                    <tr
                      key={row.id}
                      className="hover:bg-sky-50/40 transition-colors bg-white"
                    >
                      {/* Data / NF / Fornecedor */}
                      <td className="px-3 py-3 align-top whitespace-nowrap">
                        <div className="space-y-0.5">
                          <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-800 font-mono text-[10px] font-bold">
                            <FileText className="w-3 h-3 text-sky-700" />
                            <span>NF {row.numeroNf || "S/N"}</span>
                          </div>
                          <div
                            className="text-xs font-bold text-slate-800 max-w-[200px] truncate"
                            title={row.fornecedor}
                          >
                            {row.fornecedor || "Fornecedor não informado"}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {fmtDateTime(row.createdAt)}
                          </div>
                        </div>
                      </td>

                      {/* Código Material / Descrição / Vínculo ERP */}
                      <td className="px-3 py-3 align-top min-w-[270px]">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white font-mono text-[10px] font-bold">
                              {row.codigoMaterial}
                            </span>
                            {row.unidade && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px] font-semibold">
                                {row.unidade}
                              </span>
                            )}
                            {row.ncm && (
                              <span className="text-[10px] font-mono text-slate-400">
                                NCM {row.ncm}
                              </span>
                            )}
                            {row.tipo === "nao_cadastrado" ? (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-bold">
                                Não cadastrado no ERP
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-900 text-[10px] font-bold">
                                Alteração de Custo
                              </span>
                            )}
                          </div>

                          <div className="text-xs font-semibold text-slate-900 leading-snug">
                            {row.descricao}
                          </div>

                          {row.produtoErp ? (
                            <div className="text-[10px] text-emerald-800 font-semibold">
                              Produto ERP:{" "}
                              <span className="font-mono">
                                [{row.produtoErp.code || row.produtoErp.sku}]
                              </span>{" "}
                              {row.produtoErp.name}
                            </div>
                          ) : (
                            row.status === "pendente" && (
                              <div className="pt-1 flex flex-wrap items-center gap-1.5">
                                {erpOptions.length > 0 && (
                                  <select
                                    value={selectedProdByAlertId[row.id] || ""}
                                    onChange={(e) =>
                                      setSelectedProdByAlertId((prev) => ({
                                        ...prev,
                                        [row.id]: e.target.value,
                                      }))
                                    }
                                    className="rounded border border-amber-300 bg-amber-50/50 px-2 py-1 text-[11px] text-slate-800 max-w-[230px]"
                                  >
                                    <option value="">
                                      Vincular a um produto ERP existente...
                                    </option>
                                    {erpOptions.map((p) => (
                                      <option key={p.id} value={p.id}>
                                        [{p.code || p.sku}] {p.name}
                                      </option>
                                    ))}
                                  </select>
                                )}
                                <Link
                                  href="/produtos"
                                  className="inline-flex items-center gap-1 text-[10px] font-bold text-sky-700 hover:underline"
                                >
                                  <span>Cadastrar Produto</span>
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </Link>
                              </div>
                            )
                          )}
                        </div>
                      </td>

                      {/* Qtd / Total NF */}
                      <td className="px-3 py-3 align-top text-right whitespace-nowrap font-mono">
                        <div className="text-xs font-bold text-slate-800">
                          {row.quantidadeTotal != null
                            ? `${row.quantidadeTotal.toLocaleString("pt-BR")} ${
                                row.unidade || ""
                              }`
                            : "—"}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          NF: {fmtMoney(row.valorTotalNf, 2)}
                        </div>
                      </td>

                      {/* Custo s/ IPI */}
                      <td className="px-3 py-3 align-top text-right whitespace-nowrap font-mono">
                        <div className="text-[11px] text-slate-400">
                          {row.custoAnterior != null
                            ? fmtMoney(row.custoAnterior, 4)
                            : "Sem custo ant."}
                        </div>
                        <div className="text-xs font-extrabold text-slate-950">
                          → {fmtMoney(row.custoNovo, 4)}
                        </div>
                      </td>

                      {/* IPI */}
                      <td className="px-3 py-3 align-top text-right whitespace-nowrap font-mono">
                        <div className="text-[11px] text-slate-400">
                          {row.ipiAnterior != null ? fmtPct(row.ipiAnterior) : "—"}
                        </div>
                        <div className="text-xs font-bold text-slate-900">
                          → {fmtPct(row.ipiNovo)}
                        </div>
                      </td>

                      {/* Custo Final c/ IPI & Variação */}
                      <td className="px-3 py-3 align-top text-right whitespace-nowrap">
                        <div className="text-xs font-extrabold text-slate-950 font-mono">
                          {fmtMoney(row.custoFinalNovo, 4)}
                        </div>
                        {row.custoFinalAnterior != null && (
                          <div className="text-[10px] text-slate-400 font-mono">
                            Ant: {fmtMoney(row.custoFinalAnterior, 4)}
                          </div>
                        )}
                        {row.variacaoPercentual != null && (
                          <span
                            className={`mt-1 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold font-mono border ${
                              isIncrease
                                ? "bg-rose-50 border-rose-200 text-rose-700"
                                : isDecrease
                                ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                                : "bg-slate-100 border-slate-200 text-slate-700"
                            }`}
                          >
                            {isIncrease ? (
                              <TrendingUp className="w-3 h-3" />
                            ) : (
                              <TrendingDown className="w-3 h-3" />
                            )}
                            <span>
                              {isIncrease ? "+" : ""}
                              {fmtPct(row.variacaoPercentual)}
                            </span>
                          </span>
                        )}
                      </td>

                      {/* Ações */}
                      <td className="px-3 py-3 align-middle text-right whitespace-nowrap">
                        {row.status === "pendente" ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={isActing}
                              onClick={() => void handleReview(row, "approve")}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold shadow-2xs transition-colors disabled:opacity-50"
                            >
                              {isActing ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                              <span>Aprovar e Atualizar Custo</span>
                            </button>
                            <button
                              type="button"
                              disabled={isActing}
                              onClick={() => void handleReview(row, "ignore")}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-bold transition-colors disabled:opacity-50"
                            >
                              <XCircle className="w-3.5 h-3.5 text-slate-500" />
                              <span>Ignorar</span>
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-0.5">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                row.status === "aprovado"
                                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                                  : "bg-slate-100 border-slate-200 text-slate-600"
                              }`}
                            >
                              {row.status === "aprovado" ? "Aprovado" : "Ignorado"}
                            </span>
                            {row.reviewedAt && (
                              <div className="text-[9px] text-slate-400">
                                {fmtDateTime(row.reviewedAt)}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
