"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Calculator,
  CheckCircle2,
  Loader2,
  Power,
  Save,
  ShieldCheck,
} from "lucide-react";
import type { PsychologicalRoundingMode } from "@/lib/pricing/decimal";
import {
  apiGetPricingFeatureStatus,
  apiUpdatePricingFeatureStatus,
  formatDateTimePtBr,
  PRICING_FLAG_CHANGED_EVENT,
  ROUNDING_MODE_LABELS_PT_BR,
  type PricingFeatureStatusDto,
} from "@/lib/pricing/pricing-client";

export function PricingFeatureFlagPanel() {
  const [status, setStatus] = useState<PricingFeatureStatusDto | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [redMaxPct, setRedMaxPct] = useState<string>("10.00");
  const [yellowMaxPct, setYellowMaxPct] = useState<string>("20.00");
  const [staleHours, setStaleHours] = useState<string>("48");
  const [roundingMode, setRoundingMode] =
    useState<PsychologicalRoundingMode>("cents_90_up");

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiGetPricingFeatureStatus();
      setStatus(data);
      setRedMaxPct(data.settings.semaphore_red_max_pct);
      setYellowMaxPct(data.settings.semaphore_yellow_max_pct);
      setStaleHours(String(data.settings.stale_sync_threshold_hours));
      setRoundingMode(data.settings.default_rounding_mode);
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Não foi possível consultar o status do módulo de precificação.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const notifySidebarFlagChanged = (next: PricingFeatureStatusDto) => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(PRICING_FLAG_CHANGED_EVENT, {
          detail: { schemaReady: next.schemaReady, enabled: next.enabled },
        })
      );
    }
  };

  const handleToggleModuleFlag = async (nextEnabled: boolean) => {
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await apiUpdatePricingFeatureStatus({
        module_enabled: nextEnabled,
      });
      setStatus(updated);
      notifySidebarFlagChanged(updated);
      setFeedback({
        type: "success",
        text: updated.message,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Falha ao alternar feature flag do módulo.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await apiUpdatePricingFeatureStatus({
        semaphore_red_max_pct: redMaxPct,
        semaphore_yellow_max_pct: yellowMaxPct,
        stale_sync_threshold_hours: Number(staleHours),
        default_rounding_mode: roundingMode,
      });
      setStatus(updated);
      notifySidebarFlagChanged(updated);
      setFeedback({
        type: "success",
        text: "Parâmetros organizacionais do semáforo e arredondamento atualizados e auditados.",
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Erro ao salvar parâmetros do módulo.",
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading && !status) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
        <div className="inline-flex items-center gap-2 font-semibold">
          <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
          <span>Consultando feature flag do módulo de precificação...</span>
        </div>
      </div>
    );
  }

  const canToggle = Boolean(status?.permissions.canToggleFlag);
  const schemaReady = Boolean(status?.schemaReady);
  const isEnabled = Boolean(status?.enabled);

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

      {!schemaReady && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex items-start gap-3 text-xs text-amber-950">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <strong className="font-bold text-sm block">
              Migração SQL do Módulo de Precificação ainda não aplicada
            </strong>
            <p className="leading-relaxed">
              As tabelas <code>pricing_*</code> ainda não estão disponíveis neste banco.
              Por segurança (<em>fail-closed</em>), o módulo permanece oculto e
              desligado sem impactar nenhuma funcionalidade do ERP em operação.
            </p>
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Calculator className="w-4 h-4 text-sky-600" />
              <h3 className="text-sm font-bold text-slate-900">
                Feature Flag — Módulo de Precificação &amp; Margem de Contribuição
              </h3>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                  isEnabled
                    ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                    : "bg-slate-100 text-slate-700 border-slate-300"
                }`}
              >
                {isEnabled ? "ATIVO NESTA ORGANIZAÇÃO" : "DESLIGADO (FAIL-CLOSED)"}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Controla no servidor (rotas + APIs) e na barra lateral a disponibilidade da
              aba de Precificação, sem necessidade de deploy. Toda alteração é auditada.
            </p>
            {status?.settings.updated_at && (
              <p className="text-[11px] text-slate-400">
                Última atualização: {formatDateTimePtBr(status.settings.updated_at)}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {canToggle ? (
              <button
                type="button"
                disabled={saving || !schemaReady || Boolean(status?.forcedDisabledByEnv)}
                onClick={() => handleToggleModuleFlag(!isEnabled)}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition shadow-2xs disabled:opacity-50 ${
                  isEnabled
                    ? "bg-rose-600 hover:bg-rose-700 text-white"
                    : "bg-emerald-700 hover:bg-emerald-800 text-white"
                }`}
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Power className="w-3.5 h-3.5" />
                )}
                <span>
                  {isEnabled
                    ? "Desligar Módulo Imediatamente"
                    : "Ativar Módulo para esta Organização"}
                </span>
              </button>
            ) : (
              <span className="text-[11px] px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-slate-600 font-semibold">
                Somente Administrador Mestre (master_admin) pode alternar a flag
              </span>
            )}

            {isEnabled && (
              <Link
                href="/precificacao"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold"
              >
                <span>Abrir Aba</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            )}
          </div>
        </div>

        <form onSubmit={handleSaveSettings} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Semáforo Vermelho (Margem &lt; %)
              </label>
              <input
                type="text"
                disabled={!canToggle || !schemaReady}
                value={redMaxPct}
                onChange={(e) => setRedMaxPct(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono text-slate-900 disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Semáforo Amarelo (Margem até %)
              </label>
              <input
                type="text"
                disabled={!canToggle || !schemaReady}
                value={yellowMaxPct}
                onChange={(e) => setYellowMaxPct(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono text-slate-900 disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Alerta de Sync Antigo (Horas)
              </label>
              <input
                type="number"
                min={1}
                max={8760}
                disabled={!canToggle || !schemaReady}
                value={staleHours}
                onChange={(e) => setStaleHours(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono text-slate-900 disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Arredondamento Psicológico Padrão
              </label>
              <select
                disabled={!canToggle || !schemaReady}
                value={roundingMode}
                onChange={(e) =>
                  setRoundingMode(e.target.value as PsychologicalRoundingMode)
                }
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900 disabled:bg-slate-100"
              >
                {(
                  Object.keys(
                    ROUNDING_MODE_LABELS_PT_BR
                  ) as PsychologicalRoundingMode[]
                ).map((rk) => (
                  <option key={rk} value={rk}>
                    {ROUNDING_MODE_LABELS_PT_BR[rk]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            <span className="text-[11px] text-slate-500 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              <span>
                Somente leitura nos marketplaces: nenhuma ação deste módulo altera
                preços ou anúncios no Mercado Livre ou Shopee.
              </span>
            </span>

            {canToggle && schemaReady && (
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Salvar Parâmetros</span>
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
