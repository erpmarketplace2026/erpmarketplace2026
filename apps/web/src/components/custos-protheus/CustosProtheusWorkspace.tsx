"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  LineChart,
  Loader2,
  PackageCheck,
  PackagePlus,
  RefreshCw,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
  XCircle,
} from "lucide-react";
import { Header } from "@/components/layout/Header";
import { CostHistoryDrawer } from "./CostHistoryDrawer";

export interface ProtheusTriageItemDto {
  id: string;
  codigoMaterial: string;
  descricao: string;
  unidade: string;
  ncm: string | null;
  fornecedor: string | null;
  ultimaNf: string | null;
  dataUltimaEntrada: string | null;
  custoAnterior: number | null;
  custoAtual: number;
  ipiAnterior: number | null;
  ipiAtual: number;
  custoFinalAnterior: number | null;
  custoFinalAtual: number;
  variacaoCustoPct: number | null;
  variacaoIpiDiff: number | null;
  status: "novo" | "alterado" | "sincronizado" | "ignorado";
  alteracaoPendente: boolean;
  produtoErpId: string | null;
  produtoErp: {
    id: string;
    code: string;
    sku: string;
    name: string;
    custoAtual: number | null;
    ipiAtual: number;
    custoFinalAtual: number | null;
  } | null;
  updatedAt: string;
}

type TriageTabFilter = "todos" | "pendentes" | "novos" | "em_produtos";

function fmtBrl(val: number | null | undefined, maxDecimals = 4): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return val.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDecimals,
  });
}

function fmtPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "0,00%";
  return `${val.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

function formatDateBr(iso: string | null | undefined): string {
  if (!iso) return "—";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return iso;
}

export function CustosProtheusWorkspace() {
  const [filter, setFilter] = useState<TriageTabFilter>("todos");
  const [searchInput, setSearchInput] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");

  const [loading, setLoading] = useState<boolean>(true);
  const [migrationPending, setMigrationPending] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<ProtheusTriageItemDto[]>([]);
  const [kpis, setKpis] = useState({
    totalMonitorados: 0,
    alteracoesPendentes: 0,
    novosItens: 0,
    sincronizadosComProdutos: 0,
  });

  const [actingId, setActingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Modal rápido pré-preenchido para "Enviar para Produtos"
  const [sendModalItem, setSendModalItem] =
    useState<ProtheusTriageItemDto | null>(null);
  const [modalCode, setModalCode] = useState<string>("");
  const [modalSku, setModalSku] = useState<string>("");
  const [modalName, setModalName] = useState<string>("");
  const [modalUnit, setModalUnit] = useState<string>("UN");
  const [modalNcm, setModalNcm] = useState<string>("");
  const [modalSupplier, setModalSupplier] = useState<string>("");
  const [submittingModal, setSubmittingModal] = useState<boolean>(false);

  // Drawer de Histórico de Custos (gráfico Recharts + tabela cronológica)
  const [historyItem, setHistoryItem] = useState<{
    id: string;
    codigoMaterial: string;
    descricao: string;
    unidade: string;
  } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput.trim()), 260);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sp = new URLSearchParams();
      sp.set("filter", filter);
      if (debouncedSearch) sp.set("q", debouncedSearch);

      const res = await fetch(`/api/protheus-custos?${sp.toString()}`, {
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || "Falha ao carregar Custos Protheus.");
      }

      setMigrationPending(Boolean(json.migrationPending));
      if (json.kpis) setKpis(json.kpis);
      setItems(json.items ?? []);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Erro ao consultar Custos Protheus."
      );
    } finally {
      setLoading(false);
    }
  }, [filter, debouncedSearch]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openSendToProductsModal = (row: ProtheusTriageItemDto) => {
    setSendModalItem(row);
    setModalCode(row.codigoMaterial);
    setModalSku(row.codigoMaterial);
    setModalName(row.descricao);
    setModalUnit(row.unidade || "UN");
    setModalNcm(row.ncm || "");
    setModalSupplier(row.fornecedor || "");
  };

  const handleConfirmSendToProducts = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sendModalItem) return;

    setSubmittingModal(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/protheus-custos/${encodeURIComponent(sendModalItem.id)}/acao`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "enviar_para_produtos",
            code: modalCode,
            sku: modalSku,
            name: modalName,
            unit: modalUnit,
            ncm: modalNcm || null,
            supplier: modalSupplier || null,
          }),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || "Erro ao enviar para Produtos.");
      }

      setFeedback({ type: "success", message: json.message });
      setSendModalItem(null);
      await loadData();
    } catch (err) {
      setFeedback({
        type: "error",
        message:
          err instanceof Error
            ? err.message
            : "Falha ao criar produto a partir do Boletim.",
      });
    } finally {
      setSubmittingModal(false);
    }
  };

  const handleDirectAction = async (
    row: ProtheusTriageItemDto,
    action: "atualizar_em_produtos" | "ignorar"
  ) => {
    setActingId(row.id);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/protheus-custos/${encodeURIComponent(row.id)}/acao`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || "Erro ao processar ação.");
      }

      setFeedback({ type: "success", message: json.message });
      await loadData();
    } catch (err) {
      setFeedback({
        type: "error",
        message:
          err instanceof Error ? err.message : "Falha ao atualizar item.",
      });
    } finally {
      setActingId(null);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F6F8]">
      <Header platformName="Custos Protheus — Boletim de Entrada" />

      <main className="flex-1 p-4 md:p-5 space-y-4 max-w-[1600px] w-full mx-auto">
        {/* A) Cards de Resumo (KPIs) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => setFilter("todos")}
            className={`text-left p-4 rounded-xl border bg-white shadow-2xs transition ${
              filter === "todos"
                ? "border-slate-900 ring-1 ring-slate-900"
                : "border-slate-200 hover:border-slate-300"
            }`}
          >
            <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500 block">
              Total de Códigos Monitorados
            </span>
            <strong className="text-2xl font-black text-slate-900 font-mono mt-1 block">
              {kpis.totalMonitorados}
            </strong>
          </button>

          <button
            type="button"
            onClick={() => setFilter("pendentes")}
            className={`text-left p-4 rounded-xl border shadow-2xs transition ${
              kpis.alteracoesPendentes > 0
                ? filter === "pendentes"
                  ? "bg-amber-50/90 border-amber-600 ring-1 ring-amber-600"
                  : "bg-amber-50/60 border-amber-300 hover:border-amber-400"
                : filter === "pendentes"
                ? "bg-white border-slate-900 ring-1 ring-slate-900"
                : "bg-white border-slate-200 hover:border-slate-300"
            }`}
          >
            <span className="text-[10px] font-bold uppercase tracking-wide text-amber-900 flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
              Alterações de Custo/IPI Pendentes
            </span>
            <strong
              className={`text-2xl font-black font-mono mt-1 block ${
                kpis.alteracoesPendentes > 0
                  ? "text-amber-900"
                  : "text-slate-900"
              }`}
            >
              {kpis.alteracoesPendentes}
            </strong>
          </button>

          <button
            type="button"
            onClick={() => setFilter("novos")}
            className={`text-left p-4 rounded-xl border bg-white shadow-2xs transition ${
              filter === "novos"
                ? "border-sky-600 ring-1 ring-sky-600"
                : "border-slate-200 hover:border-sky-300"
            }`}
          >
            <span className="text-[10px] font-bold uppercase tracking-wide text-sky-800 flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5 text-sky-600" />
              Novos Itens (Não enviados p/ Produtos)
            </span>
            <strong className="text-2xl font-black text-sky-900 font-mono mt-1 block">
              {kpis.novosItens}
            </strong>
          </button>

          <button
            type="button"
            onClick={() => setFilter("em_produtos")}
            className={`text-left p-4 rounded-xl border bg-white shadow-2xs transition ${
              filter === "em_produtos"
                ? "border-emerald-600 ring-1 ring-emerald-600"
                : "border-slate-200 hover:border-emerald-300"
            }`}
          >
            <span className="text-[10px] font-bold uppercase tracking-wide text-emerald-800 flex items-center gap-1">
              <PackageCheck className="w-3.5 h-3.5 text-emerald-600" />
              Sincronizados com Produtos
            </span>
            <strong className="text-2xl font-black text-emerald-800 font-mono mt-1 block">
              {kpis.sincronizadosComProdutos}
            </strong>
          </button>
        </div>

        {/* B) Barra de Filtros e Busca */}
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              {(
                [
                  { id: "todos", label: "Todos" },
                  { id: "pendentes", label: "Alterações Pendentes" },
                  { id: "novos", label: "Novos" },
                  { id: "em_produtos", label: "Já em Produtos" },
                ] as Array<{ id: TriageTabFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-bold transition ${
                    filter === tab.id
                      ? "bg-slate-900 text-white shadow-2xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative min-w-[270px] flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Buscar por Código, Descrição, Fornecedor ou NF..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-600"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              href="/produtos"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700"
            >
              <span>Ir para Produtos ERP</span>
              <ExternalLink className="w-3 h-3" />
            </Link>
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
              />
              <span>Atualizar</span>
            </button>
          </div>
        </div>

        {/* Aviso de Migration SQL Pendente */}
        {migrationPending && (
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 flex items-start gap-3 text-xs text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <strong className="font-bold block">
                Migration SQL pendente no Supabase
              </strong>
              <p>
                Execute a migration{" "}
                <code className="font-mono bg-amber-100 px-1.5 py-0.5 rounded">
                  supabase/migrations/20261230120000_create_protheus_custos_module.sql
                </code>{" "}
                no SQL Editor do Supabase para habilitar as tabelas de Custos Protheus.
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

        {/* C) Tabela Principal de Triagem */}
        <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-900 text-slate-100 text-[10px] font-bold uppercase tracking-wider">
                  <th className="px-3.5 py-2.5">Código &amp; Produto</th>
                  <th className="px-3.5 py-2.5 text-right">Custo Unitário</th>
                  <th className="px-3.5 py-2.5 text-right">IPI</th>
                  <th className="px-3.5 py-2.5 text-right">Custo Final (c/ IPI)</th>
                  <th className="px-3.5 py-2.5">Status</th>
                  <th className="px-3.5 py-2.5 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80">
                {loading && items.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="py-16 text-center text-xs text-slate-500"
                    >
                      <div className="inline-flex items-center gap-2 font-semibold">
                        <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
                        <span>Carregando triagem de Custos Protheus...</span>
                      </div>
                    </td>
                  </tr>
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-16 text-center">
                      <div className="max-w-md mx-auto space-y-1.5 px-4">
                        <PackageCheck className="w-8 h-8 text-emerald-500 mx-auto mb-1" />
                        <div className="text-sm font-bold text-slate-800">
                          Nenhum item encontrado para este filtro
                        </div>
                        <p className="text-xs text-slate-500">
                          Quando novos Boletins de Entrada (.txt) chegarem via Google Apps Script, os custos unitários reais, IPI e o histórico anual aparecerão automaticamente aqui.
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  items.map((row) => {
                    const isActing = actingId === row.id;

                    // Se o produto já está cadastrado em Produtos ERP, compara o custo/IPI atual do ERP
                    // contra o novo valor da NF do Protheus para conferência lado a lado!
                    const hasErpBaseline =
                      row.produtoErp != null && row.produtoErp.custoAtual != null;
                    const refLabel = hasErpBaseline ? "ERP" : "Ant.";
                    const refCost = hasErpBaseline
                      ? row.produtoErp!.custoAtual
                      : row.custoAnterior;
                    const refIpi = hasErpBaseline
                      ? row.produtoErp!.ipiAtual
                      : row.ipiAnterior;
                    const refFinal = hasErpBaseline
                      ? row.produtoErp!.custoFinalAtual
                      : row.custoFinalAnterior;

                    const diffCostRs =
                      refCost !== null ? row.custoAtual - refCost : null;
                    const diffCostPct =
                      hasErpBaseline
                        ? refCost !== null && refCost > 0
                          ? ((row.custoAtual - refCost) / refCost) * 100
                          : null
                        : row.variacaoCustoPct;

                    const showCostDiff =
                      refCost !== null &&
                      (Math.abs(row.custoAtual - refCost) > 0.01 ||
                        (diffCostPct !== null && Math.abs(diffCostPct) >= 0.5));
                    const isSameAsErpCost =
                      hasErpBaseline && !showCostDiff && refCost !== null;

                    const showIpiDiff =
                      refIpi !== null && Math.abs(row.ipiAtual - refIpi) >= 0.01;

                    const diffFinalRs =
                      refFinal !== null ? row.custoFinalAtual - refFinal : null;
                    const showFinalDiff =
                      refFinal !== null &&
                      Math.abs(row.custoFinalAtual - refFinal) > 0.01;

                    const isUp = diffCostPct !== null && diffCostPct > 0;
                    const isDown = diffCostPct !== null && diffCostPct < 0;

                    return (
                      <tr
                        key={row.id}
                        className="hover:bg-sky-50/40 transition-colors bg-white"
                      >
                        {/* 1. Código & Produto */}
                        <td className="px-3.5 py-3 align-top min-w-[290px]">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white font-mono text-[11px] font-bold">
                                {row.codigoMaterial}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10px] font-semibold">
                                {row.unidade}
                              </span>
                              {row.ncm && (
                                <span className="text-[10px] font-mono text-slate-400">
                                  NCM {row.ncm}
                                </span>
                              )}
                            </div>

                            <div className="text-xs font-bold text-slate-900 leading-snug">
                              {row.descricao}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                              {row.ultimaNf && (
                                <span className="inline-flex items-center gap-1 font-mono font-semibold text-slate-600">
                                  <FileText className="w-3 h-3 text-sky-700" />
                                  NF {row.ultimaNf}
                                </span>
                              )}
                              {row.dataUltimaEntrada && (
                                <span>• {formatDateBr(row.dataUltimaEntrada)}</span>
                              )}
                              {row.fornecedor && (
                                <span
                                  className="truncate max-w-[260px]"
                                  title={row.fornecedor}
                                >
                                  • {row.fornecedor}
                                </span>
                              )}
                            </div>

                            {row.produtoErp && (
                              <div className="text-[10px] text-emerald-800 font-semibold">
                                Vinculado em Produtos:{" "}
                                <span className="font-mono">
                                  [{row.produtoErp.code || row.produtoErp.sku}]
                                </span>{" "}
                                {row.produtoErp.name}
                              </div>
                            )}
                          </div>
                        </td>

                        {/* 2. Custo Unitário */}
                        <td className="px-3.5 py-3 align-top text-right whitespace-nowrap font-mono">
                          {showCostDiff ? (
                            <div className="space-y-1">
                              <div className="inline-flex items-center gap-1 text-xs">
                                <span className="text-[10px] font-sans font-semibold text-slate-400">
                                  {refLabel}:
                                </span>
                                <span className="text-slate-500 line-through">
                                  {fmtBrl(refCost)}
                                </span>
                                <ArrowRight className="w-3 h-3 text-slate-400" />
                                <strong className="font-extrabold text-slate-950">
                                  {fmtBrl(row.custoAtual)}
                                </strong>
                              </div>
                              {diffCostPct !== null && (
                                <div className="flex items-center justify-end gap-1">
                                  <span
                                    className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold border ${
                                      isUp
                                        ? "bg-rose-50 border-rose-200 text-rose-700"
                                        : isDown
                                        ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                                        : "bg-slate-100 border-slate-200 text-slate-700"
                                    }`}
                                  >
                                    {isUp ? (
                                      <TrendingUp className="w-3 h-3" />
                                    ) : (
                                      <TrendingDown className="w-3 h-3" />
                                    )}
                                    <span>
                                      {isUp ? "+" : ""}
                                      {fmtPct(diffCostPct)}
                                    </span>
                                    {diffCostRs !== null && (
                                      <span className="opacity-85">
                                        ({diffCostRs > 0 ? "+" : ""}
                                        {fmtBrl(diffCostRs, 2)})
                                      </span>
                                    )}
                                  </span>
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              <strong className="text-xs font-bold text-slate-900 block">
                                {fmtBrl(row.custoAtual)}
                              </strong>
                              {isSameAsErpCost && (
                                <span className="text-[10px] font-sans font-semibold text-emerald-700 block">
                                  Igual ao ERP ({fmtBrl(refCost, 2)})
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        {/* 3. IPI */}
                        <td className="px-3.5 py-3 align-top text-right whitespace-nowrap font-mono">
                          {showIpiDiff ? (
                            <div className="space-y-0.5">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-300 text-amber-950 text-[11px] font-bold">
                                <span className="text-[10px] font-sans opacity-75">
                                  {refLabel}:
                                </span>
                                <span>{fmtPct(refIpi)}</span>
                                <ArrowRight className="w-3 h-3" />
                                <span>{fmtPct(row.ipiAtual)}</span>
                              </span>
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              <span className="text-xs font-semibold text-slate-700 block">
                                {fmtPct(row.ipiAtual)}
                              </span>
                              {hasErpBaseline && (
                                <span className="text-[10px] font-sans text-slate-400 block">
                                  ERP: {fmtPct(refIpi)}
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        {/* 4. Custo Final (c/ IPI) */}
                        <td className="px-3.5 py-3 align-top text-right whitespace-nowrap font-mono">
                          {showFinalDiff ? (
                            <div className="space-y-0.5">
                              <div className="text-xs font-extrabold text-slate-950">
                                {fmtBrl(row.custoFinalAtual)}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {refLabel}: {fmtBrl(refFinal)}
                                {diffFinalRs !== null && (
                                  <span
                                    className={`ml-1 font-bold ${
                                      diffFinalRs > 0
                                        ? "text-rose-700"
                                        : "text-emerald-700"
                                    }`}
                                  >
                                    ({diffFinalRs > 0 ? "+" : ""}
                                    {fmtBrl(diffFinalRs, 2)})
                                  </span>
                                )}
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              <strong className="text-xs font-extrabold text-slate-950 block">
                                {fmtBrl(row.custoFinalAtual)}
                              </strong>
                              {hasErpBaseline && refFinal !== null && (
                                <span className="text-[10px] font-sans text-emerald-700 block">
                                  ERP: {fmtBrl(refFinal, 2)}
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        {/* 5. Status */}
                        <td className="px-3.5 py-3 align-top whitespace-nowrap">
                          {row.status === "alterado" && row.alteracaoPendente ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-bold">
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-600" />
                              Alterado
                            </span>
                          ) : !row.produtoErpId && row.status !== "ignorado" ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-100 border border-sky-300 text-sky-900 text-[10px] font-bold">
                              <span className="w-1.5 h-1.5 rounded-full bg-sky-600" />
                              Novo
                            </span>
                          ) : row.produtoErpId ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                              Em Produtos
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-bold">
                              Ignorado
                            </span>
                          )}
                        </td>

                        {/* 6. Ações */}
                        <td className="px-3.5 py-3 align-middle text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {!row.produtoErpId ? (
                              <>
                                <button
                                  type="button"
                                  disabled={isActing}
                                  onClick={() => openSendToProductsModal(row)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold shadow-2xs transition-colors disabled:opacity-50"
                                >
                                  <PackagePlus className="w-3.5 h-3.5" />
                                  <span>Enviar para Produtos</span>
                                </button>
                                {row.alteracaoPendente && (
                                  <button
                                    type="button"
                                    disabled={isActing}
                                    onClick={() =>
                                      void handleDirectAction(row, "ignorar")
                                    }
                                    title="Ignorar este item"
                                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-semibold"
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                    <span>Ignorar</span>
                                  </button>
                                )}
                              </>
                            ) : hasErpBaseline && !showCostDiff && !showIpiDiff ? (
                              <span
                                title="O custo e o IPI da NF já estão iguais ao cadastro atual em Produtos ERP."
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Já atualizado</span>
                              </span>
                            ) : (
                              (row.alteracaoPendente || showCostDiff || showIpiDiff) && (
                                <>
                                  <button
                                    type="button"
                                    disabled={isActing}
                                    onClick={() =>
                                      void handleDirectAction(
                                        row,
                                        "atualizar_em_produtos"
                                      )
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold shadow-2xs transition-colors disabled:opacity-50"
                                  >
                                    {isActing ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Check className="w-3.5 h-3.5" />
                                    )}
                                    <span>Atualizar em Produtos</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isActing}
                                    onClick={() =>
                                      void handleDirectAction(row, "ignorar")
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-semibold"
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                    <span>Ignorar</span>
                                  </button>
                                </>
                              )
                            )}

                            {/* Botão Histórico em TODAS as linhas */}
                            <button
                              type="button"
                              onClick={() =>
                                setHistoryItem({
                                  id: row.id,
                                  codigoMaterial: row.codigoMaterial,
                                  descricao: row.descricao,
                                  unidade: row.unidade,
                                })
                              }
                              title="Ver gráfico de evolução histórica de custos deste material"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-sky-50 hover:border-sky-400 text-slate-700 hover:text-sky-800 text-[11px] font-bold transition-colors"
                            >
                              <LineChart className="w-3.5 h-3.5 text-sky-700" />
                              <span>Histórico</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </main>

      {/* Modal Rápido Pré-Preenchido: "Enviar para Produtos" */}
      {sendModalItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4">
          <form
            onSubmit={handleConfirmSendToProducts}
            className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <PackagePlus className="w-4 h-4 text-sky-700" />
                <h3 className="text-sm font-extrabold text-slate-900">
                  Enviar Material para Cadastro de Produtos ERP
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSendModalItem(null)}
                className="p-1 rounded-lg text-slate-500 hover:bg-slate-200/70"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div className="p-3 rounded-xl bg-sky-50/80 border border-sky-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-[10px] font-bold uppercase text-sky-800 block">
                    Custo Unitário (s/ IPI)
                  </span>
                  <strong className="text-sm font-extrabold font-mono text-slate-950">
                    {fmtBrl(sendModalItem.custoAtual)}
                  </strong>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase text-sky-800 block">
                    IPI de Entrada
                  </span>
                  <strong className="text-sm font-extrabold font-mono text-slate-950">
                    {fmtPct(sendModalItem.ipiAtual)}
                  </strong>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase text-emerald-800 block">
                    Custo Final (c/ IPI)
                  </span>
                  <strong className="text-sm font-extrabold font-mono text-emerald-900">
                    {fmtBrl(sendModalItem.custoFinalAtual)}
                  </strong>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Código do Produto (Protheus)*
                  </label>
                  <input
                    type="text"
                    required
                    value={modalCode}
                    onChange={(e) => setModalCode(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono font-bold text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    SKU Interno*
                  </label>
                  <input
                    type="text"
                    required
                    value={modalSku}
                    onChange={(e) => setModalSku(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono font-bold text-slate-900"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Nome / Descrição em Produtos*
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={modalName}
                  onChange={(e) => setModalName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-semibold text-slate-900"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Unidade*
                  </label>
                  <input
                    type="text"
                    required
                    value={modalUnit}
                    onChange={(e) => setModalUnit(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono uppercase text-slate-900"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    NCM
                  </label>
                  <input
                    type="text"
                    value={modalNcm}
                    onChange={(e) => setModalNcm(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-slate-900"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Fornecedor
                </label>
                <input
                  type="text"
                  value={modalSupplier}
                  onChange={(e) => setModalSupplier(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-slate-900"
                />
              </div>

              <p className="text-[11px] text-slate-500">
                Após confirmar, o produto será criado na aba{" "}
                <strong>Produtos</strong> já com Custo e IPI sincronizados para você vincular aos anúncios do Mercado Livre ou Shopee.
              </p>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submittingModal}
                onClick={() => setSendModalItem(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submittingModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-xs disabled:opacity-50"
              >
                {submittingModal ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                <span>Confirmar e Criar em Produtos</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* D) Drawer Lateral de Histórico de Custos (Evolução Anual + Gráfico Recharts) */}
      <CostHistoryDrawer
        triageItem={historyItem}
        onClose={() => setHistoryItem(null)}
      />
    </div>
  );
}
