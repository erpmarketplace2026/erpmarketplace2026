"use client";

import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Code2,
  Copy,
  Eye,
  FileCheck2,
  History,
  Loader2,
  Pencil,
  Plus,
  Power,
  RotateCcw,
  Save,
  ShieldCheck,
  Sliders,
  Trash2,
} from "lucide-react";
import type { FormulaPreviewCaseComparison } from "@/lib/pricing/pricing-repository";
import type {
  CostInputType,
  FormulaStepDefinition,
  FormulaValueUnit,
  IpiInputType,
  MarketplaceFeeTier,
  PresumedCreditType,
  PricingFamily,
  PricingFormulaOutputBindings,
} from "@/lib/pricing/types";
import {
  apiCreateFormula,
  apiCreateProfile,
  apiManageFormula,
  apiManageProfile,
  apiPreviewFormula,
  apiSaveFeeRule,
  apiSaveFormulaDraft,
  apiSaveProfileDraft,
  formatCurrencyPtBr,
  formatDateTimePtBr,
  formatPctPtBr,
  pctInputToRatioString,
  ratioStringToPctInput,
  type PricingFormulaRecordDto,
  type PricingMarketplaceFeeRuleRowDto,
  type PricingPermissionsDto,
  type PricingProfileRecordDto,
} from "@/lib/pricing/pricing-client";

interface ProfilesAndFormulasTabProps {
  profiles: PricingProfileRecordDto[];
  formulas: PricingFormulaRecordDto[];
  feeRules: PricingMarketplaceFeeRuleRowDto[];
  stores: Array<{
    id: string;
    platform: "mercadolivre" | "shopee";
    seller_id: string;
    account_name: string;
    store_key: string;
  }>;
  permissions: PricingPermissionsDto;
  onChanged: () => void;
}

const WHITELISTED_FORMULA_TOKENS = [
  "custo",
  "preco",
  "ipi_entrada",
  "ipi_saida",
  "taxa_marketplace",
  "taxa_fixa_rs",
  "frete_vendedor",
  "retorno_marketplace_rs",
  "pis_cofins",
  "icms_entrada",
  "icms_venda",
  "credito_presumido",
  "difal_media",
  "min(a, b)",
  "max(a, b)",
  "round(x, 2)",
  "abs(x)",
  "if(preco >= 79, a, b)",
];

export function ProfilesAndFormulasTab({
  profiles,
  formulas,
  feeRules,
  stores,
  permissions,
  onChanged,
}: ProfilesAndFormulasTabProps) {
  const [subView, setSubView] = useState<"profiles" | "formulas" | "fee_rules">(
    "profiles"
  );
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  // =========================================================================
  // ESTADO DO EDITOR DE PERFIL
  // =========================================================================
  const [editingProfileMode, setEditingProfileMode] = useState<
    null | { kind: "create" | "duplicate" | "edit"; source?: PricingProfileRecordDto }
  >(null);
  const [profName, setProfName] = useState("");
  const [profDesc, setProfDesc] = useState("");
  const [profFamily, setProfFamily] = useState<PricingFamily>("ttd_478");
  const [profCostType, setProfCostType] = useState<CostInputType>(
    "compra_antes_dos_creditos"
  );
  const [profIpiType, setProfIpiType] = useState<IpiInputType>("entrada");
  const [profFormulaVerId, setProfFormulaVerId] = useState<string>("");
  const [profPisEntradaPct, setProfPisEntradaPct] = useState("9.25");
  const [profPisVendaPct, setProfPisVendaPct] = useState("9.25");
  const [profIcmsEntradaPct, setProfIcmsEntradaPct] = useState("12");
  const [profIcmsVendaPct, setProfIcmsVendaPct] = useState("9.5");
  const [profCredTipo, setProfCredTipo] = useState<PresumedCreditType>(
    "percentual_do_icms_venda"
  );
  const [profCredPct, setProfCredPct] = useState("77.38");
  const [profDifalPct, setProfDifalPct] = useState("10");
  const [profValidFrom, setProfValidFrom] = useState("");
  const [profValidTo, setProfValidTo] = useState("");
  const [profNotes, setProfNotes] = useState("");

  const [confirmProfilePublishId, setConfirmProfilePublishId] = useState<
    string | null
  >(null);
  const [profilePreviewChecked, setProfilePreviewChecked] = useState<boolean>(false);
  const [expandedHistoryProfileId, setExpandedHistoryProfileId] = useState<
    string | null
  >(null);

  // =========================================================================
  // ESTADO DO EDITOR DE FÓRMULA AST + PREVIEW OBRIGATÓRIO
  // =========================================================================
  const [editingFormula, setEditingFormula] = useState<
    null | { kind: "create" | "edit"; source?: PricingFormulaRecordDto }
  >(null);
  const [formName, setFormName] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formFamilyHint, setFormFamilyHint] = useState<PricingFamily>("custom");
  const [formSteps, setFormSteps] = useState<FormulaStepDefinition[]>([]);
  const [formOutputs, setFormOutputs] = useState<PricingFormulaOutputBindings>({
    custo_base: "",
    imposto_venda: "",
    receita_liquida: "",
    margem_rs: "",
    margem_pct: "",
  });
  const [formReverseExpr, setFormReverseExpr] = useState("");
  const [formChangeNotes, setFormChangeNotes] = useState("");
  const [activeStepIdxForToken, setActiveStepIdxForToken] = useState<number>(0);

  const [formulaPreviewResult, setFormulaPreviewResult] = useState<{
    valid: boolean;
    issues: Array<{ code: string; severity: "error" | "warning"; message: string; stepId?: string }>;
    comparisons: FormulaPreviewCaseComparison[];
  } | null>(null);
  const [formulaPublishConfirmed, setFormulaPublishConfirmed] =
    useState<boolean>(false);

  // =========================================================================
  // ESTADO DO EDITOR DE REGRAS DE FAIXAS (ML / SHOPEE)
  // =========================================================================
  const [selectedRuleId, setSelectedRuleId] = useState<string>("");
  const [rulePlatform, setRulePlatform] = useState<"mercadolivre" | "shopee">(
    "shopee"
  );
  const [ruleSellerId, setRuleSellerId] = useState<string>("");
  const [ruleName, setRuleName] = useState<string>("");
  const [ruleTiers, setRuleTiers] = useState<MarketplaceFeeTier[]>([]);

  const publishedFormulaOptions = useMemo(
    () =>
      formulas
        .filter((f) => f.currentPublishedVersionId && f.publishedDefinition)
        .map((f) => ({
          versionId: f.currentPublishedVersionId!,
          label: `${f.name} (v${f.publishedDefinition!.versionNumber})`,
        })),
    [formulas]
  );

  const openProfileEditor = (
    kind: "create" | "duplicate" | "edit",
    source?: PricingProfileRecordDto
  ) => {
    setBanner(null);
    const def = source?.latestDraftDefinition ?? source?.publishedDefinition ?? null;
    setEditingProfileMode({ kind, source });
    setProfName(
      kind === "duplicate" && source
        ? `${source.name} (Cópia)`
        : source?.name || ""
    );
    setProfDesc(source?.description || "");
    setProfFamily(def?.family || "ttd_478");
    setProfCostType(def?.costType || "compra_antes_dos_creditos");
    setProfIpiType(def?.ipiType || "entrada");
    setProfFormulaVerId(
      source?.latestDraftDefinition?.formulaVersionRowId ||
        source?.publishedFormulaVersionRowId ||
        publishedFormulaOptions[0]?.versionId ||
        ""
    );
    setProfPisEntradaPct(
      def ? ratioStringToPctInput(def.parameters.pisCofinsEntrada) : "9.25"
    );
    setProfPisVendaPct(
      def ? ratioStringToPctInput(def.parameters.pisCofinsVenda) : "9.25"
    );
    setProfIcmsEntradaPct(
      def ? ratioStringToPctInput(def.parameters.icmsEntrada) : "12"
    );
    setProfIcmsVendaPct(
      def ? ratioStringToPctInput(def.parameters.icmsVenda) : "9.5"
    );
    setProfCredTipo(
      def?.parameters.creditoPresumidoTipo || "percentual_do_icms_venda"
    );
    setProfCredPct(
      def?.parameters.creditoPresumidoIcms
        ? ratioStringToPctInput(def.parameters.creditoPresumidoIcms)
        : "0"
    );
    setProfDifalPct(
      def ? ratioStringToPctInput(def.parameters.difalMedia) : "10"
    );
    setProfValidFrom(source?.validFrom || "");
    setProfValidTo(source?.validTo || "");
    setProfNotes("");
  };

  const handleSaveProfileDraft = async () => {
    if (!editingProfileMode) return;
    setBusy(true);
    setBanner(null);
    try {
      const parameters = {
        pisCofinsEntrada: pctInputToRatioString(profPisEntradaPct),
        pisCofinsVenda: pctInputToRatioString(profPisVendaPct),
        icmsEntrada: pctInputToRatioString(profIcmsEntradaPct),
        icmsVenda: pctInputToRatioString(profIcmsVendaPct),
        creditoPresumidoTipo: profCredTipo,
        creditoPresumidoIcms:
          profCredTipo === "none" ? null : pctInputToRatioString(profCredPct),
        difalMedia: pctInputToRatioString(profDifalPct),
      };

      if (editingProfileMode.kind === "edit" && editingProfileMode.source) {
        await apiSaveProfileDraft(editingProfileMode.source.id, {
          name: profName,
          description: profDesc || null,
          family: profFamily,
          costType: profCostType,
          ipiType: profIpiType,
          formulaVersionId: profFormulaVerId || null,
          parameters,
          validFrom: profValidFrom || null,
          validTo: profValidTo || null,
          changeNotes: profNotes || null,
        });
        setBanner({
          type: "success",
          text: "Nova versão em rascunho do perfil salva com sucesso (a versão publicada atual permanece intacta até publicação pelo master_admin).",
        });
      } else {
        await apiCreateProfile({
          duplicateFromProfileId:
            editingProfileMode.kind === "duplicate"
              ? editingProfileMode.source?.id
              : undefined,
          name: profName,
          description: profDesc || null,
          family: profFamily,
          costType: profCostType,
          ipiType: profIpiType,
          formulaVersionId: profFormulaVerId || null,
          parameters,
          validFrom: profValidFrom || null,
          validTo: profValidTo || null,
          changeNotes: profNotes || null,
          publishImmediately: false,
        });
        setBanner({
          type: "success",
          text: "Rascunho de novo perfil criado com sucesso. Revise e publique quando estiver validado.",
        });
      }
      setEditingProfileMode(null);
      onChanged();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao salvar rascunho do perfil.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePublishProfileDraft = async (profileId: string) => {
    setBusy(true);
    setBanner(null);
    try {
      await apiManageProfile(profileId, {
        action: "publish_draft",
        previewConfirmed: profilePreviewChecked,
      });
      setConfirmProfilePublishId(null);
      setProfilePreviewChecked(false);
      setBanner({
        type: "success",
        text: "Nova versão oficial do perfil validada no preview comparativo, publicada e auditada!",
      });
      onChanged();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao publicar versão do perfil.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleProfileActive = async (prof: PricingProfileRecordDto) => {
    setBusy(true);
    setBanner(null);
    try {
      await apiManageProfile(prof.id, {
        action: prof.isActive ? "deactivate" : "activate",
      });
      setBanner({
        type: "success",
        text: prof.isActive
          ? `Perfil "${prof.name}" desativado (simulações históricas permanecem legíveis).`
          : `Perfil "${prof.name}" reativado.`,
      });
      onChanged();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao alterar status do perfil.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRollbackProfileVersion = async (
    profileId: string,
    targetVersionId: string,
    verNum: number
  ) => {
    setBusy(true);
    setBanner(null);
    try {
      await apiManageProfile(profileId, {
        action: "rollback_to_version",
        targetVersionId,
        previewConfirmed: true,
      });
      setBanner({
        type: "success",
        text: `Versão histórica v${verNum} restaurada como uma nova versão publicada imutável!`,
      });
      onChanged();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao restaurar versão.",
      });
    } finally {
      setBusy(false);
    }
  };

  // =========================================================================
  // HANDLERS DE FÓRMULAS AST
  // =========================================================================
  const openFormulaEditor = (
    kind: "create" | "edit",
    source?: PricingFormulaRecordDto
  ) => {
    setBanner(null);
    setFormulaPreviewResult(null);
    setFormulaPublishConfirmed(false);
    const baseDef =
      source?.latestDraftDefinition ??
      source?.publishedDefinition ??
      formulas[0]?.publishedDefinition ??
      null;

    setEditingFormula({ kind, source });
    setFormName(
      kind === "create"
        ? source
          ? `${source.name} (Customizada)`
          : "Nova Fórmula Fiscal"
        : source?.name || ""
    );
    setFormDesc(source?.description || "");
    setFormFamilyHint(source?.familyHint || "custom");
    setFormSteps(
      baseDef
        ? baseDef.steps.map((s) => ({ ...s }))
        : [
            {
              id: "custo_base_calc",
              label: "Custo Base",
              expression: "custo",
              unit: "BRL",
            },
            {
              id: "imposto_venda_calc",
              label: "Imposto de Venda",
              expression: "preco * icms_venda + (preco - preco * icms_venda) * pis_cofins",
              unit: "BRL",
            },
            {
              id: "receita_liquida_calc",
              label: "Receita Líquida",
              expression:
                "preco - imposto_venda_calc - preco * taxa_marketplace - taxa_fixa_rs - frete_vendedor + retorno_marketplace_rs",
              unit: "BRL",
            },
            {
              id: "margem_rs_calc",
              label: "Margem de Contribuição (R$)",
              expression: "receita_liquida_calc - custo_base_calc",
              unit: "BRL",
            },
            {
              id: "margem_pct_calc",
              label: "Margem % sobre Receita Líquida",
              expression: "if(receita_liquida_calc > 0, margem_rs_calc / receita_liquida_calc, 0)",
              unit: "RATIO",
            },
          ]
    );
    setFormOutputs(
      baseDef
        ? { ...baseDef.outputs }
        : {
            custo_base: "custo_base_calc",
            imposto_venda: "imposto_venda_calc",
            receita_liquida: "receita_liquida_calc",
            margem_rs: "margem_rs_calc",
            margem_pct: "margem_pct_calc",
          }
    );
    setFormReverseExpr(baseDef?.reversePriceExpression || "");
    setFormChangeNotes("");
    setActiveStepIdxForToken(0);
  };

  const handleRunFormulaPreview = async () => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await apiPreviewFormula({
        previousFormulaVersionId:
          editingFormula?.source?.currentPublishedVersionId ?? null,
        steps: formSteps,
        outputs: formOutputs,
        reversePriceExpression: formReverseExpr.trim() || null,
      });
      setFormulaPreviewResult({
        valid: res.valid,
        issues: res.validation.issues,
        comparisons: res.comparisons,
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Erro ao executar pré-visualização da fórmula.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveFormulaDraftClick = async () => {
    if (!editingFormula) return;
    setBusy(true);
    setBanner(null);
    try {
      if (editingFormula.kind === "edit" && editingFormula.source) {
        await apiSaveFormulaDraft(editingFormula.source.id, {
          name: formName,
          description: formDesc || null,
          familyHint: formFamilyHint,
          steps: formSteps,
          outputs: formOutputs,
          reversePriceExpression: formReverseExpr.trim() || null,
          changeNotes: formChangeNotes || null,
        });
      } else {
        await apiCreateFormula({
          name: formName,
          description: formDesc || null,
          familyHint: formFamilyHint,
          steps: formSteps,
          outputs: formOutputs,
          reversePriceExpression: formReverseExpr.trim() || null,
          changeNotes: formChangeNotes || null,
          publishImmediately: false,
        });
      }
      setBanner({
        type: "success",
        text: "Rascunho da fórmula validado pelo parser AST e salvo com sucesso!",
      });
      setEditingFormula(null);
      onChanged();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao salvar rascunho da fórmula.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePublishExistingFormulaDraft = async (
    formula: PricingFormulaRecordDto
  ) => {
    setBusy(true);
    setBanner(null);
    try {
      await apiManageFormula(formula.id, {
        action: "publish_draft",
        draftVersionId: formula.latestDraftDefinition?.versionRowId,
        previewConfirmed: true,
      });
      setBanner({
        type: "success",
        text: `Nova versão da fórmula "${formula.name}" validada, publicada e auditada!`,
      });
      onChanged();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao publicar fórmula.",
      });
    } finally {
      setBusy(false);
    }
  };

  // =========================================================================
  // HANDLERS DE REGRAS DE FAIXAS DE TAXAS E FRETE POR LOJA
  // =========================================================================
  const selectRuleForEdit = (rule: PricingMarketplaceFeeRuleRowDto) => {
    setSelectedRuleId(rule.id);
    setRulePlatform(rule.platform);
    setRuleSellerId(rule.seller_id || "");
    setRuleName(rule.name);
    setRuleTiers(rule.tiers.map((t) => ({ ...t })));
  };

  const startNewStoreFeeRule = (platform: "mercadolivre" | "shopee") => {
    setSelectedRuleId("new");
    setRulePlatform(platform);
    setRuleSellerId("");
    setRuleName(
      platform === "shopee"
        ? "Regra Padrão Shopee da Loja"
        : "Tabela de Faixas Mercado Livre"
    );
    setRuleTiers(
      platform === "shopee"
        ? [
            {
              id: "shp_padrao",
              label: "Shopee Comissão + Taxa Fixa por Item",
              minPrice: "0",
              maxPrice: null,
              listingType: "any",
              commissionPctPoints: "20.00",
              fixedFeeRs: "4.00",
              commissionCapRs: "100.00",
              sellerShippingRs: "0.00",
              freeShippingMandatory: true,
            },
          ]
        : [
            {
              id: "ml_ate_79",
              label: "Abaixo de R$ 79,00 (com taxa fixa)",
              minPrice: "0",
              maxPrice: "79.00",
              listingType: "any",
              commissionPctPoints: null,
              fixedFeeRs: "6.00",
              sellerShippingRs: "0.00",
              freeShippingMandatory: false,
            },
            {
              id: "ml_79_mais",
              label: "A partir de R$ 79,00 (frete grátis obrigatório)",
              minPrice: "79.00",
              maxPrice: null,
              listingType: "any",
              commissionPctPoints: null,
              fixedFeeRs: "0.00",
              sellerShippingRs: "20.45",
              freeShippingMandatory: true,
            },
          ]
    );
  };

  const handleSaveFeeRule = async () => {
    setBusy(true);
    setBanner(null);
    try {
      await apiSaveFeeRule({
        platform: rulePlatform,
        sellerId: ruleSellerId,
        name: ruleName,
        tiers: ruleTiers,
      });
      setBanner({
        type: "success",
        text: "Tabela configurável de faixas/taxas salva e auditada com sucesso!",
      });
      setSelectedRuleId("");
      onChanged();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao salvar regra de taxas.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Sub-navegação interna */}
      <div className="bg-white border border-slate-200 rounded-xl p-2 shadow-2xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubView("profiles")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition ${
              subView === "profiles"
                ? "bg-slate-900 text-white"
                : "bg-slate-50 hover:bg-slate-100 text-slate-700"
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Perfis de Categoria ({profiles.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setSubView("formulas")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition ${
              subView === "formulas"
                ? "bg-slate-900 text-white"
                : "bg-slate-50 hover:bg-slate-100 text-slate-700"
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Fórmulas AST Seguras ({formulas.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setSubView("fee_rules")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition ${
              subView === "fee_rules"
                ? "bg-slate-900 text-white"
                : "bg-slate-50 hover:bg-slate-100 text-slate-700"
            }`}
          >
            <FileCheck2 className="w-3.5 h-3.5" />
            <span>Regras de Faixas por Loja ML / Shopee ({feeRules.length})</span>
          </button>
        </div>

        <span className="text-[11px] text-slate-500 px-2 flex items-center gap-1">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
          <span>
            Versões publicadas são imutáveis • Publicação restrita a{" "}
            <strong>master_admin</strong>
          </span>
        </span>
      </div>

      {banner && (
        <div
          className={`rounded-xl border p-3 text-xs flex items-start gap-2 ${
            banner.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-900"
          }`}
        >
          {banner.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          )}
          <span className="font-semibold">{banner.text}</span>
        </div>
      )}

      {/* =====================================================================
          VISÃO A: PERFIS DE PRECIFICAÇÃO
         ===================================================================== */}
      {subView === "profiles" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Perfis de Precificação (7 Perfis Padrão + Customizados)
              </h3>
              <p className="text-xs text-slate-500">
                Editar parâmetros cria uma nova versão sem alterar simulações já salvas.
              </p>
            </div>
            {permissions.canDraft && (
              <button
                type="button"
                onClick={() => openProfileEditor("create")}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold shadow-2xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Novo Perfil</span>
              </button>
            )}
          </div>

          {/* Formulário de Criação / Duplicação / Rascunho de Nova Versão */}
          {editingProfileMode && (
            <div className="bg-white border-2 border-sky-500 rounded-xl p-4 shadow-sm space-y-3.5">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <h4 className="text-xs font-bold text-slate-900 uppercase">
                  {editingProfileMode.kind === "create"
                    ? "Criar Novo Perfil em Rascunho"
                    : editingProfileMode.kind === "duplicate"
                    ? `Duplicar Perfil "${editingProfileMode.source?.name}"`
                    : `Nova Versão em Rascunho para "${editingProfileMode.source?.name}"`}
                </h4>
                <button
                  type="button"
                  onClick={() => setEditingProfileMode(null)}
                  className="text-xs text-slate-500 hover:text-slate-800 font-semibold"
                >
                  Cancelar
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Nome do Perfil
                  </label>
                  <input
                    type="text"
                    value={profName}
                    onChange={(e) => setProfName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Família Fiscal
                  </label>
                  <select
                    value={profFamily}
                    onChange={(e) => setProfFamily(e.target.value as PricingFamily)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                  >
                    <option value="ttd_478">Família TTD 478</option>
                    <option value="cs">Família CS</option>
                    <option value="custom">Customizada</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Fórmula Vinculada
                  </label>
                  <select
                    value={profFormulaVerId}
                    onChange={(e) => setProfFormulaVerId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                  >
                    {publishedFormulaOptions.map((opt) => (
                      <option key={opt.versionId} value={opt.versionId}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    Tipo de Custo
                  </label>
                  <select
                    value={profCostType}
                    onChange={(e) =>
                      setProfCostType(e.target.value as CostInputType)
                    }
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs text-slate-900"
                  >
                    <option value="compra_antes_dos_creditos">
                      Compra antes dos créditos
                    </option>
                    <option value="com_credito">Custo c/ crédito</option>
                    <option value="liquido">Custo líquido</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    Tipo de IPI
                  </label>
                  <select
                    value={profIpiType}
                    onChange={(e) => setProfIpiType(e.target.value as IpiInputType)}
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs text-slate-900"
                  >
                    <option value="entrada">IPI de Entrada</option>
                    <option value="saida">IPI de Saída</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    ICMS Entrada (%)
                  </label>
                  <input
                    type="text"
                    value={profIcmsEntradaPct}
                    onChange={(e) => setProfIcmsEntradaPct(e.target.value)}
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    ICMS Venda (%)
                  </label>
                  <input
                    type="text"
                    value={profIcmsVendaPct}
                    onChange={(e) => setProfIcmsVendaPct(e.target.value)}
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    PIS/COFINS Venda (%)
                  </label>
                  <input
                    type="text"
                    value={profPisVendaPct}
                    onChange={(e) => {
                      setProfPisVendaPct(e.target.value);
                      setProfPisEntradaPct(e.target.value);
                    }}
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    Difal Média (%)
                  </label>
                  <input
                    type="text"
                    value={profDifalPct}
                    onChange={(e) => setProfDifalPct(e.target.value)}
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="md:col-span-2">
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    Regra de Crédito Presumido de ICMS
                  </label>
                  <select
                    value={profCredTipo}
                    onChange={(e) =>
                      setProfCredTipo(e.target.value as PresumedCreditType)
                    }
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs text-slate-900"
                  >
                    <option value="percentual_do_icms_venda">
                      % sobre o ICMS de venda (padrão TTD 478)
                    </option>
                    <option value="pontos_percentuais_sobre_venda_sem_ipi">
                      Pontos % sobre a venda sem IPI (padrão CS Importado)
                    </option>
                    <option value="none">Sem crédito presumido</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    Valor Créd. Presumido (%)
                  </label>
                  <input
                    type="text"
                    disabled={profCredTipo === "none"}
                    value={profCredTipo === "none" ? "0" : profCredPct}
                    onChange={(e) => setProfCredPct(e.target.value)}
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono text-slate-900 disabled:bg-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    Motivo da Alteração
                  </label>
                  <input
                    type="text"
                    value={profNotes}
                    onChange={(e) => setProfNotes(e.target.value)}
                    placeholder="Ex: Revisão alíquota Q1"
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    Vigência Inicial (Opcional)
                  </label>
                  <input
                    type="date"
                    value={profValidFrom}
                    onChange={(e) => setProfValidFrom(e.target.value)}
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    Vigência Final (Opcional)
                  </label>
                  <input
                    type="date"
                    value={profValidTo}
                    onChange={(e) => setProfValidTo(e.target.value)}
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs text-slate-900"
                  />
                </div>
                <div className="flex items-end justify-end">
                  <button
                    type="button"
                    disabled={busy || !profName.trim()}
                    onClick={handleSaveProfileDraft}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
                  >
                    {busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    <span>Salvar Versão em Rascunho</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Grade de Cartões dos Perfis */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            {profiles.map((prof) => {
              const def = prof.publishedDefinition ?? prof.latestDraftDefinition;
              const p = def?.parameters;
              const hasDraft = Boolean(prof.latestDraftDefinition);
              const showHistory = expandedHistoryProfileId === prof.id;

              return (
                <div
                  key={prof.id}
                  className={`bg-white border rounded-xl p-4 shadow-2xs space-y-3 ${
                    prof.isActive ? "border-slate-200" : "border-slate-200 opacity-70"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h4 className="text-sm font-bold text-slate-900">
                          {prof.name}
                        </h4>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-700">
                          {prof.family === "ttd_478"
                            ? "Família TTD 478"
                            : prof.family === "cs"
                            ? "Família CS"
                            : "Custom"}
                        </span>
                        {prof.isSystemDefault && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-[10px] font-bold text-sky-800">
                            Padrão Empresa
                          </span>
                        )}
                        {prof.publishedDefinition && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono font-bold text-emerald-800">
                            Publicado v{prof.publishedDefinition.versionNumber}
                          </span>
                        )}
                        {hasDraft && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-300 text-[10px] font-mono font-bold text-amber-900">
                            Rascunho v{prof.latestDraftDefinition!.versionNumber} pendente
                          </span>
                        )}
                      </div>
                      {prof.description && (
                        <p className="text-xs text-slate-500 mt-0.5">
                          {prof.description}
                        </p>
                      )}
                    </div>
                  </div>

                  {p && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 border border-slate-200/80 rounded-lg p-2.5 text-[11px]">
                      <div>
                        <span className="text-slate-500 block text-[10px]">
                          ICMS Ent. / Venda
                        </span>
                        <strong className="font-mono text-slate-900">
                          {ratioStringToPctInput(p.icmsEntrada)}% /{" "}
                          {ratioStringToPctInput(p.icmsVenda)}%
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[10px]">
                          PIS/COFINS
                        </span>
                        <strong className="font-mono text-slate-900">
                          {ratioStringToPctInput(p.pisCofinsVenda)}%
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[10px]">
                          Créd. Presumido
                        </span>
                        <strong className="font-mono text-slate-900">
                          {p.creditoPresumidoIcms
                            ? `${ratioStringToPctInput(p.creditoPresumidoIcms)}%`
                            : "Não tem"}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[10px]">
                          Difal Média / IPI
                        </span>
                        <strong className="font-mono text-slate-900">
                          {ratioStringToPctInput(p.difalMedia)}% ({def?.ipiType})
                        </strong>
                      </div>
                    </div>
                  )}

                  {/* Caixa de confirmação de preview para publicar rascunho (somente master_admin) */}
                  {hasDraft &&
                    permissions.canPublish &&
                    confirmProfilePublishId === prof.id && (
                      <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 space-y-2 text-xs text-amber-950">
                        <div className="font-bold">
                          Confirmar publicação da versão v
                          {prof.latestDraftDefinition!.versionNumber}?
                        </div>
                        <p className="text-[11px]">
                          O servidor executará o preview comparativo nos 7 casos oficiais,
                          arquivará a versão anterior sem alterá-la e registrará auditoria.
                        </p>
                        <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                          <input
                            type="checkbox"
                            checked={profilePreviewChecked}
                            onChange={(e) =>
                              setProfilePreviewChecked(e.target.checked)
                            }
                            className="rounded border-amber-400 text-emerald-700"
                          />
                          <span>
                            Confirmo os parâmetros e autorizo publicar esta versão oficial
                          </span>
                        </label>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmProfilePublishId(null);
                              setProfilePreviewChecked(false);
                            }}
                            className="px-2.5 py-1 rounded border border-amber-300 bg-white text-[11px] font-bold"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            disabled={busy || !profilePreviewChecked}
                            onClick={() => handlePublishProfileDraft(prof.id)}
                            className="px-3 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold disabled:opacity-50"
                          >
                            Publicar Versão v{prof.latestDraftDefinition!.versionNumber}
                          </button>
                        </div>
                      </div>
                    )}

                  {/* Barra de ações do cartão */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {permissions.canDraft && (
                        <>
                          <button
                            type="button"
                            onClick={() => openProfileEditor("edit", prof)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-bold text-slate-800"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>Editar (Nova Versão)</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openProfileEditor("duplicate", prof)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-bold text-slate-800"
                          >
                            <Copy className="w-3 h-3" />
                            <span>Duplicar</span>
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedHistoryProfileId(showHistory ? null : prof.id)
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700"
                      >
                        <History className="w-3 h-3" />
                        <span>Versões ({prof.versions.length})</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {hasDraft &&
                        permissions.canPublish &&
                        confirmProfilePublishId !== prof.id && (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmProfilePublishId(prof.id);
                              setProfilePreviewChecked(false);
                            }}
                            className="px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold"
                          >
                            Publicar Rascunho
                          </button>
                        )}

                      {permissions.canPublish && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleToggleProfileActive(prof)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 text-[11px] font-semibold text-slate-600 hover:text-slate-900"
                          title="Ativar ou desativar perfil sem apagar histórico"
                        >
                          <Power className="w-3 h-3" />
                          <span>{prof.isActive ? "Desativar" : "Ativar"}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Histórico de Versões do Perfil */}
                  {showHistory && (
                    <div className="pt-2 border-t border-slate-200 space-y-1.5">
                      <div className="text-[10px] font-bold uppercase text-slate-500">
                        Histórico de Versões Imutáveis
                      </div>
                      {prof.versions.map((v) => (
                        <div
                          key={v.id}
                          className="flex items-center justify-between text-[11px] bg-slate-50 px-2.5 py-1.5 rounded border border-slate-200"
                        >
                          <div>
                            <strong className="font-mono">v{v.versionNumber}</strong>{" "}
                            <span className="uppercase text-[9px] font-bold px-1.5 py-0.2 rounded bg-white border border-slate-300">
                              {v.status}
                            </span>{" "}
                            <span className="text-slate-500">
                              • {formatDateTimePtBr(v.publishedAt || v.createdAt)}
                            </span>
                            {v.changeNotes && (
                              <span className="text-slate-700"> — {v.changeNotes}</span>
                            )}
                          </div>
                          {permissions.canPublish &&
                            v.status === "archived" && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleRollbackProfileVersion(
                                    prof.id,
                                    v.id,
                                    v.versionNumber
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[10px] font-bold text-slate-800"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Restaurar</span>
                              </button>
                            )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* =====================================================================
          VISÃO B: EDITOR SEGURO DE FÓRMULAS AST + PRÉ-VISUALIZAÇÃO LADO A LADO
         ===================================================================== */}
      {subView === "formulas" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Fórmulas Fiscais e Comerciais (Parser AST Seguro — Zero eval)
              </h3>
              <p className="text-xs text-slate-500">
                Toda fórmula passa por validação de sintaxe, ciclo DAG, unidades (R$ × %)
                e pré-visualização comparativa obrigatória antes da publicação.
              </p>
            </div>
            {permissions.canDraft && (
              <button
                type="button"
                onClick={() => openFormulaEditor("create")}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold shadow-2xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nova Fórmula AST</span>
              </button>
            )}
          </div>

          {editingFormula && (
            <div className="bg-white border-2 border-sky-500 rounded-xl p-4 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <h4 className="text-xs font-bold uppercase text-slate-900">
                  {editingFormula.kind === "create"
                    ? "Criar Nova Fórmula AST"
                    : `Editar Nova Versão em Rascunho — ${editingFormula.source?.name}`}
                </h4>
                <button
                  type="button"
                  onClick={() => setEditingFormula(null)}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-900"
                >
                  Fechar Editor
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Nome da Fórmula
                  </label>
                  <input
                    type="text"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Família Base
                  </label>
                  <select
                    value={formFamilyHint}
                    onChange={(e) =>
                      setFormFamilyHint(e.target.value as PricingFamily)
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                  >
                    <option value="ttd_478">TTD 478</option>
                    <option value="cs">CS</option>
                    <option value="custom">Customizada</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Notas desta Versão
                  </label>
                  <input
                    type="text"
                    value={formChangeNotes}
                    onChange={(e) => setFormChangeNotes(e.target.value)}
                    placeholder="O que mudou nesta versão?"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                  />
                </div>
              </div>

              {/* Catálogo de Variáveis e Funções Permitidas (Clique para Inserir no Passo Ativo) */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1.5">
                <div className="text-[10px] font-bold uppercase text-slate-600">
                  Catálogo Whitelist de Variáveis e Funções (clique para inserir no passo{" "}
                  #{activeStepIdxForToken + 1})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {WHITELISTED_FORMULA_TOKENS.map((tok) => (
                    <button
                      key={tok}
                      type="button"
                      onClick={() => {
                        setFormSteps((prev) =>
                          prev.map((st, idx) =>
                            idx === activeStepIdxForToken
                              ? {
                                  ...st,
                                  expression: st.expression
                                    ? `${st.expression} ${tok}`
                                    : tok,
                                }
                              : st
                          )
                        );
                      }}
                      className="px-2 py-0.5 rounded bg-white hover:bg-sky-50 border border-slate-300 hover:border-sky-400 text-[11px] font-mono text-slate-800"
                    >
                      {tok}
                    </button>
                  ))}
                </div>
              </div>

              {/* Passos Intermediários Nomeados */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900">
                    Passos Intermediários da Fórmula ({formSteps.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setFormSteps((prev) => [
                        ...prev,
                        {
                          id: `passo_${prev.length + 1}`,
                          label: `Novo Passo ${prev.length + 1}`,
                          expression: "0",
                          unit: "BRL",
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-bold text-slate-800"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Adicionar Passo</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {formSteps.map((step, idx) => (
                    <div
                      key={idx}
                      onFocus={() => setActiveStepIdxForToken(idx)}
                      className={`grid grid-cols-1 md:grid-cols-12 gap-2 p-2.5 rounded-lg border ${
                        activeStepIdxForToken === idx
                          ? "bg-sky-50/40 border-sky-300"
                          : "bg-slate-50/60 border-slate-200"
                      }`}
                    >
                      <div className="md:col-span-2">
                        <label className="block text-[9px] font-bold uppercase text-slate-500">
                          ID Variável
                        </label>
                        <input
                          type="text"
                          value={step.id}
                          onChange={(e) =>
                            setFormSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx ? { ...s, id: e.target.value } : s
                              )
                            )
                          }
                          className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-mono text-slate-900 bg-white"
                        />
                      </div>
                      <div className="md:col-span-3">
                        <label className="block text-[9px] font-bold uppercase text-slate-500">
                          Rótulo no Detalhamento
                        </label>
                        <input
                          type="text"
                          value={step.label}
                          onChange={(e) =>
                            setFormSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx ? { ...s, label: e.target.value } : s
                              )
                            )
                          }
                          className="w-full rounded border border-slate-300 px-2 py-1 text-xs text-slate-900 bg-white"
                        />
                      </div>
                      <div className="md:col-span-5">
                        <label className="block text-[9px] font-bold uppercase text-slate-500">
                          Expressão Matemática (AST)
                        </label>
                        <input
                          type="text"
                          value={step.expression}
                          onChange={(e) =>
                            setFormSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx
                                  ? { ...s, expression: e.target.value }
                                  : s
                              )
                            )
                          }
                          className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-mono text-slate-900 bg-white"
                        />
                      </div>
                      <div className="md:col-span-2 flex items-end gap-1.5">
                        <div className="flex-1">
                          <label className="block text-[9px] font-bold uppercase text-slate-500">
                            Unidade
                          </label>
                          <select
                            value={step.unit}
                            onChange={(e) =>
                              setFormSteps((prev) =>
                                prev.map((s, i) =>
                                  i === idx
                                    ? {
                                        ...s,
                                        unit: e.target.value as FormulaValueUnit,
                                      }
                                    : s
                                )
                              )
                            }
                            className="w-full rounded border border-slate-300 px-1.5 py-1 text-xs font-semibold text-slate-900 bg-white"
                          >
                            <option value="BRL">R$ (BRL)</option>
                            <option value="RATIO">% Razão</option>
                            <option value="SCALAR">Escalar</option>
                          </select>
                        </div>
                        {formSteps.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setFormSteps((prev) =>
                                prev.filter((_, i) => i !== idx)
                              )
                            }
                            className="p-1.5 text-slate-400 hover:text-rose-600"
                            title="Remover passo"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Vínculo das 5 Saídas Obrigatórias */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100">
                {(
                  [
                    ["custo_base", "Saída: Custo Base (R$)"],
                    ["imposto_venda", "Saída: Imposto Venda (R$)"],
                    ["receita_liquida", "Saída: Receita Líq. (R$)"],
                    ["margem_rs", "Saída: Margem (R$)"],
                    ["margem_pct", "Saída: Margem (%)"],
                  ] as const
                ).map(([outKey, outLabel]) => (
                  <div key={outKey}>
                    <label className="block text-[10px] font-bold text-slate-700 mb-0.5">
                      {outLabel}
                    </label>
                    <select
                      value={formOutputs[outKey]}
                      onChange={(e) =>
                        setFormOutputs((prev) => ({
                          ...prev,
                          [outKey]: e.target.value,
                        }))
                      }
                      className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono text-slate-900"
                    >
                      <option value="">Selecione...</option>
                      {formSteps.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.id}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              {/* Botões de Preview Comparativo e Salvar Rascunho */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRunFormulaPreview}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-black shadow-2xs disabled:opacity-50"
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                  <span>1. Validar AST &amp; Pré-Visualizar Lado a Lado (7 Casos Reais)</span>
                </button>

                <button
                  type="button"
                  disabled={busy || !formName.trim()}
                  onClick={handleSaveFormulaDraftClick}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>2. Salvar Versão em Rascunho</span>
                </button>
              </div>

              {/* Resultado do Preview Comparativo */}
              {formulaPreviewResult && (
                <div className="space-y-3 pt-2 border-t border-slate-200">
                  {formulaPreviewResult.issues.length > 0 && (
                    <div className="space-y-1">
                      {formulaPreviewResult.issues.map((iss, idx) => (
                        <div
                          key={idx}
                          className={`p-2.5 rounded-lg border text-xs flex items-center gap-2 ${
                            iss.severity === "error"
                              ? "bg-rose-50 border-rose-300 text-rose-900 font-bold"
                              : "bg-amber-50 border-amber-300 text-amber-900"
                          }`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            [{iss.code}] {iss.stepId ? `(Passo ${iss.stepId}) ` : ""}
                            {iss.message}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {formulaPreviewResult.valid && (
                    <div className="space-y-2">
                      <div className="text-xs font-bold text-emerald-800 flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        <span>
                          Fórmula aprovada na análise estática AST! Confira abaixo o
                          comparativo Antigo × Novo nos 7 casos reais da planilha:
                        </span>
                      </div>
                      <div className="overflow-x-auto border border-slate-200 rounded-lg">
                        <table className="w-full text-xs border-collapse">
                          <thead>
                            <tr className="bg-slate-100 text-slate-700 text-[10px] font-bold uppercase">
                              <th className="px-2.5 py-1.5 text-left">Caso de Referência</th>
                              <th className="px-2.5 py-1.5 text-right">Margem Anterior</th>
                              <th className="px-2.5 py-1.5 text-right">Nova Margem</th>
                              <th className="px-2.5 py-1.5 text-right">Diferença (Δ)</th>
                            </tr>
                          </thead>
                          <tbody>
                            {formulaPreviewResult.comparisons.map((cmp) => (
                              <tr
                                key={cmp.caseName}
                                className="border-t border-slate-200"
                              >
                                <td className="px-2.5 py-1.5">
                                  <div className="font-bold text-slate-900">
                                    {cmp.caseName}
                                  </div>
                                  <div className="text-[10px] text-slate-500">
                                    {cmp.inputsSummary}
                                  </div>
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-mono text-slate-600">
                                  {cmp.previousResult
                                    ? `${formatCurrencyPtBr(
                                        cmp.previousResult.marginRs
                                      )} (${formatPctPtBr(
                                        cmp.previousResult.marginPct
                                      )})`
                                    : "—"}
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-mono font-bold text-slate-900">
                                  {formatCurrencyPtBr(cmp.candidateResult.marginRs)} (
                                  {formatPctPtBr(cmp.candidateResult.marginPct)})
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-mono">
                                  {cmp.deltaMarginRs
                                    ? `${formatCurrencyPtBr(
                                        cmp.deltaMarginRs
                                      )} (${formatPctPtBr(
                                        cmp.deltaMarginPctPoints
                                      )})`
                                    : "0,00"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Lista de Fórmulas Cadastradas */}
          <div className="space-y-3">
            {formulas.map((f) => {
              const hasDraft = Boolean(f.latestDraftDefinition);
              return (
                <div
                  key={f.id}
                  className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-bold text-slate-900">{f.name}</h4>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700">
                        {f.slug}
                      </span>
                      {f.publishedDefinition && (
                        <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800">
                          Publicada v{f.publishedDefinition.versionNumber} (
                          {f.publishedDefinition.steps.length} passos)
                        </span>
                      )}
                      {hasDraft && (
                        <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-amber-50 border border-amber-300 text-amber-900">
                          Rascunho v{f.latestDraftDefinition!.versionNumber} pendente
                        </span>
                      )}
                    </div>
                    {f.description && (
                      <p className="text-xs text-slate-500">{f.description}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {permissions.canDraft && (
                      <>
                        <button
                          type="button"
                          onClick={() => openFormulaEditor("edit", f)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Editar Fórmula (Nova Versão)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openFormulaEditor("create", f)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>Duplicar</span>
                        </button>
                      </>
                    )}

                    {hasDraft && permissions.canPublish && (
                      <label className="inline-flex items-center gap-2 bg-amber-50 border border-amber-300 px-2.5 py-1 rounded-lg text-[11px]">
                        <input
                          type="checkbox"
                          checked={formulaPublishConfirmed}
                          onChange={(e) =>
                            setFormulaPublishConfirmed(e.target.checked)
                          }
                          className="rounded border-amber-400"
                        />
                        <span className="font-semibold text-amber-950">
                          Preview conferido
                        </span>
                        <button
                          type="button"
                          disabled={busy || !formulaPublishConfirmed}
                          onClick={() => handlePublishExistingFormulaDraft(f)}
                          className="px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-bold disabled:opacity-50"
                        >
                          Publicar v{f.latestDraftDefinition!.versionNumber}
                        </button>
                      </label>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* =====================================================================
          VISÃO C: TABELAS CONFIGURÁVEIS DE FAIXAS DE TAXA FIXA E FRETE POR LOJA
         ===================================================================== */}
      {subView === "fee_rules" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Regras Configuráveis de Taxas e Faixas por Loja (Mercado Livre &amp; Shopee)
              </h3>
              <p className="text-xs text-slate-500">
                Usadas na estabilização de mudança de faixa do cálculo reverso e na regra
                editável por loja Shopee (com taxa fixa por item).
              </p>
            </div>
            {permissions.canDraft && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => startNewStoreFeeRule("shopee")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EE4D2D] hover:bg-[#D73211] text-white text-xs font-bold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Nova Regra Loja Shopee</span>
                </button>
                <button
                  type="button"
                  onClick={() => startNewStoreFeeRule("mercadolivre")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Nova Regra Loja ML</span>
                </button>
              </div>
            )}
          </div>

          {selectedRuleId && (
            <div className="bg-white border-2 border-sky-500 rounded-xl p-4 shadow-sm space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Marketplace
                  </label>
                  <select
                    value={rulePlatform}
                    onChange={(e) =>
                      setRulePlatform(
                        e.target.value as "mercadolivre" | "shopee"
                      )
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                  >
                    <option value="shopee">Shopee</option>
                    <option value="mercadolivre">Mercado Livre</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Loja Específica (ou Padrão da Organização)
                  </label>
                  <select
                    value={ruleSellerId}
                    onChange={(e) => setRuleSellerId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                  >
                    <option value="">Padrão Geral deste Marketplace</option>
                    {stores
                      .filter((s) => s.platform === rulePlatform)
                      .map((s) => (
                        <option key={s.seller_id} value={s.seller_id}>
                          {s.account_name} (#{s.seller_id})
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Nome da Regra
                  </label>
                  <input
                    type="text"
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                  />
                </div>
              </div>

              <div className="space-y-2">
                {ruleTiers.map((tier, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-2 sm:grid-cols-6 gap-2 bg-slate-50 border border-slate-200 rounded-lg p-2.5"
                  >
                    <div className="sm:col-span-2">
                      <label className="block text-[9px] font-bold uppercase text-slate-500">
                        Descrição da Faixa
                      </label>
                      <input
                        type="text"
                        value={tier.label}
                        onChange={(e) =>
                          setRuleTiers((prev) =>
                            prev.map((t, i) =>
                              i === idx ? { ...t, label: e.target.value } : t
                            )
                          )
                        }
                        className="w-full rounded border border-slate-300 px-2 py-1 text-xs bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold uppercase text-slate-500">
                        Preço Mín. (R$)
                      </label>
                      <input
                        type="text"
                        value={tier.minPrice}
                        onChange={(e) =>
                          setRuleTiers((prev) =>
                            prev.map((t, i) =>
                              i === idx ? { ...t, minPrice: e.target.value } : t
                            )
                          )
                        }
                        className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-mono bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold uppercase text-slate-500">
                        Preço Máx. (vazio=∞)
                      </label>
                      <input
                        type="text"
                        value={tier.maxPrice ?? ""}
                        onChange={(e) =>
                          setRuleTiers((prev) =>
                            prev.map((t, i) =>
                              i === idx
                                ? {
                                    ...t,
                                    maxPrice: e.target.value.trim() || null,
                                  }
                                : t
                            )
                          )
                        }
                        className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-mono bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold uppercase text-slate-500">
                        Comissão (%) / Fixa (R$)
                      </label>
                      <div className="flex gap-1">
                        <input
                          type="text"
                          placeholder="% anúncio"
                          value={tier.commissionPctPoints ?? ""}
                          onChange={(e) =>
                            setRuleTiers((prev) =>
                              prev.map((t, i) =>
                                i === idx
                                  ? {
                                      ...t,
                                      commissionPctPoints:
                                        e.target.value.trim() || null,
                                    }
                                  : t
                              )
                            )
                          }
                          className="w-1/2 rounded border border-slate-300 px-1.5 py-1 text-xs font-mono bg-white"
                        />
                        <input
                          type="text"
                          value={tier.fixedFeeRs}
                          onChange={(e) =>
                            setRuleTiers((prev) =>
                              prev.map((t, i) =>
                                i === idx
                                  ? { ...t, fixedFeeRs: e.target.value }
                                  : t
                              )
                            )
                          }
                          className="w-1/2 rounded border border-slate-300 px-1.5 py-1 text-xs font-mono bg-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold uppercase text-slate-500">
                        Frete Vend. (R$)
                      </label>
                      <input
                        type="text"
                        value={tier.sellerShippingRs ?? "0"}
                        onChange={(e) =>
                          setRuleTiers((prev) =>
                            prev.map((t, i) =>
                              i === idx
                                ? { ...t, sellerShippingRs: e.target.value }
                                : t
                            )
                          )
                        }
                        className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-mono bg-white"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() =>
                    setRuleTiers((prev) => [
                      ...prev,
                      {
                        id: `faixa_${prev.length + 1}`,
                        label: `Faixa ${prev.length + 1}`,
                        minPrice: "0",
                        maxPrice: null,
                        fixedFeeRs: "0",
                        sellerShippingRs: "0",
                      },
                    ])
                  }
                  className="text-xs font-bold text-sky-700 hover:underline"
                >
                  + Adicionar nova faixa de preço
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedRuleId("")}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-700"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSaveFeeRule}
                    className="px-4 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold"
                  >
                    Salvar Regra Configurável
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {feeRules.map((rule) => (
              <div
                key={rule.id}
                className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <span
                      className={`text-[10px] font-black px-1.5 py-0.5 rounded mr-2 ${
                        rule.platform === "mercadolivre"
                          ? "bg-[#FFE600] text-slate-950"
                          : "bg-[#EE4D2D] text-white"
                      }`}
                    >
                      {rule.platform === "mercadolivre" ? "ML" : "SHOPEE"}
                    </span>
                    <strong className="text-xs font-bold text-slate-900">
                      {rule.name}
                    </strong>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Escopo:{" "}
                      {rule.seller_id
                        ? `Loja #${rule.seller_id}`
                        : "Regra padrão da organização"}
                    </div>
                  </div>
                  {permissions.canDraft && (
                    <button
                      type="button"
                      onClick={() => selectRuleForEdit(rule)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 text-xs font-bold text-slate-800 hover:bg-slate-50"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>Editar</span>
                    </button>
                  )}
                </div>

                <div className="space-y-1 text-[11px]">
                  {rule.tiers.map((t) => (
                    <div
                      key={t.id}
                      className="bg-slate-50 border border-slate-200/80 rounded px-2.5 py-1.5 flex items-center justify-between"
                    >
                      <span className="font-medium text-slate-700">
                        {t.label} ({formatCurrencyPtBr(t.minPrice)} →{" "}
                        {t.maxPrice ? formatCurrencyPtBr(t.maxPrice) : "∞"})
                      </span>
                      <span className="font-mono font-semibold text-slate-900">
                        {t.commissionPctPoints
                          ? `${formatPctPtBr(t.commissionPctPoints)} + `
                          : ""}
                        Fixa {formatCurrencyPtBr(t.fixedFeeRs)} | Frete{" "}
                        {formatCurrencyPtBr(t.sellerShippingRs || "0")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
