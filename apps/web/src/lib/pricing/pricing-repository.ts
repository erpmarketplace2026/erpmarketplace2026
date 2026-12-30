import { fetchAllSupabaseRows } from "@/lib/catalogo/mlCatalogRepository";
import { buildEnrichedErpProducts } from "@/lib/erp/ppf-calculator";
import { matchesStoreFilter } from "@/lib/stores/store-scope";
import type { ErpPpfRoll, ErpProduct } from "@/types/erp-products";
import {
  calculateMarginToPrice,
  calculatePriceToMargin,
  createImmutableSimulationSnapshot,
} from "./calculator";
import {
  resolveSkuCostAndIpi,
  type ErpKitComponentCostInput,
  type ErpProductCostSnapshotInput,
  type PricingProductCostRecordInput,
} from "./cost-resolver";
import { Decimal, type PsychologicalRoundingMode } from "./decimal";
import {
  computeCodeLinkSuggestions,
  previewCodeLinksSpreadsheet,
  type ExternalCodeSystem,
  type InternalProductForMatching,
  type UnlinkedMarketplaceCandidate,
} from "./depara-engine";
import {
  PricingApiError,
  recordPricingAuditLog,
  type PricingDbClient,
  type PricingOrgSettings,
  type PricingTenantAuthContext,
} from "./feature-flag";
import { validateFormulaDefinition } from "./formula-ast";
import {
  buildCanonicalListingIdentity,
  deduplicateListingsByCanonicalIdentity,
  deriveMlFixedFeeFromSyncedListing,
  resolveListingPriceForSimulation,
  resolveShopeeListingFeesFromRule,
  type CanonicalListingIdentity,
  type RawListingCandidate,
  type ShopeeOrdersHistoricalReference,
} from "./listing-identity";
import {
  createDefaultSeedMarketplaceFeeRules,
  SEED_PRICING_FORMULAS,
  SEED_PRICING_PROFILES,
} from "./seed-profiles";
import type {
  ForwardCalculationResult,
  MarketplaceFeeInputs,
  MarketplaceFeeRuleSet,
  MarketplaceFeeTier,
  PricingFamily,
  PricingFormulaDefinition,
  PricingProfileDefinition,
  PricingProfileParameters,
  ReverseCalculationResult,
} from "./types";

// ============================================================================
// 1. SEED IDEMPOTENTE POR ORGANIZAÇÃO (7 PERFIS + 3 FÓRMULAS + REGRAS DE FAIXA)
// ============================================================================

export async function ensureOrganizationPricingSeed(
  db: PricingDbClient,
  organizationId: string,
  actorUserId?: string | null
): Promise<void> {
  const nowIso = new Date().toISOString();

  // 1.1 Fórmulas padrão
  const { data: existingFormulas, error: formErr } = await db
    .from("pricing_formulas")
    .select("id, slug, current_published_version_id")
    .eq("organization_id", organizationId);

  if (formErr) {
    throw new PricingApiError(500, "DB_ERROR", `Erro ao consultar fórmulas: ${formErr.message}`);
  }

  const formulaBySlug = new Map<
    string,
    { id: string; current_published_version_id: string | null }
  >();
  for (const f of existingFormulas ?? []) {
    formulaBySlug.set(String(f.slug), {
      id: String(f.id),
      current_published_version_id: f.current_published_version_id
        ? String(f.current_published_version_id)
        : null,
    });
  }

  const formulaVersionIdBySeedId = new Map<string, string>();

  for (const seedFormula of SEED_PRICING_FORMULAS) {
    let formulaEntry = formulaBySlug.get(seedFormula.slug);
    const familyHint = seedFormula.slug.startsWith("ttd") ? "ttd_478" : "cs";

    if (!formulaEntry) {
      const { data: createdHeader, error: insErr } = await db
        .from("pricing_formulas")
        .insert({
          organization_id: organizationId,
          slug: seedFormula.slug,
          name: seedFormula.name,
          family_hint: familyHint,
          is_system_default: true,
          is_active: true,
          created_by: actorUserId ?? null,
        })
        .select("id, current_published_version_id")
        .single();

      if (insErr || !createdHeader) {
        // Caso corrida concorrente tenha criado, relê por slug + organization_id
        const { data: reread } = await db
          .from("pricing_formulas")
          .select("id, current_published_version_id")
          .eq("organization_id", organizationId)
          .eq("slug", seedFormula.slug)
          .single();
        if (!reread) {
          throw new PricingApiError(
            500,
            "SEED_FORMULA_FAILED",
            insErr?.message || "Falha ao inicializar fórmula padrão."
          );
        }
        formulaEntry = {
          id: String(reread.id),
          current_published_version_id: reread.current_published_version_id
            ? String(reread.current_published_version_id)
            : null,
        };
      } else {
        formulaEntry = {
          id: String(createdHeader.id),
          current_published_version_id: null,
        };
      }
      formulaBySlug.set(seedFormula.slug, formulaEntry);
    }

    if (formulaEntry.current_published_version_id) {
      formulaVersionIdBySeedId.set(seedFormula.id, formulaEntry.current_published_version_id);
      continue;
    }

    const { data: existingV1 } = await db
      .from("pricing_formula_versions")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("formula_id", formulaEntry.id)
      .eq("version_number", 1)
      .maybeSingle();

    let versionId: string;
    if (existingV1?.id) {
      versionId = String(existingV1.id);
    } else {
      const { data: createdVer, error: verErr } = await db
        .from("pricing_formula_versions")
        .insert({
          organization_id: organizationId,
          formula_id: formulaEntry.id,
          version_number: 1,
          status: "published",
          steps_definition: seedFormula.steps,
          output_bindings: seedFormula.outputs,
          reverse_price_expression: seedFormula.reversePriceExpression ?? null,
          change_notes: "Seed oficial inicial da empresa",
          created_by: actorUserId ?? null,
          published_by: actorUserId ?? null,
          published_at: nowIso,
        })
        .select("id")
        .single();

      if (verErr || !createdVer) {
        throw new PricingApiError(
          500,
          "SEED_FORMULA_VER_FAILED",
          verErr?.message || "Falha ao criar v1 da fórmula padrão."
        );
      }
      versionId = String(createdVer.id);
    }

    await db
      .from("pricing_formulas")
      .update({ current_published_version_id: versionId })
      .eq("organization_id", organizationId)
      .eq("id", formulaEntry.id);

    formulaVersionIdBySeedId.set(seedFormula.id, versionId);
  }

  // 1.2 Os 7 Perfis padrão
  const { data: existingProfiles, error: profErr } = await db
    .from("pricing_profiles")
    .select("id, slug, current_published_version_id")
    .eq("organization_id", organizationId);

  if (profErr) {
    throw new PricingApiError(500, "DB_ERROR", `Erro ao consultar perfis: ${profErr.message}`);
  }

  const profileBySlug = new Map<
    string,
    { id: string; current_published_version_id: string | null }
  >();
  for (const p of existingProfiles ?? []) {
    profileBySlug.set(String(p.slug), {
      id: String(p.id),
      current_published_version_id: p.current_published_version_id
        ? String(p.current_published_version_id)
        : null,
    });
  }

  const fallbackFormulaVerId = Array.from(formulaVersionIdBySeedId.values())[0];

  for (const seedProf of SEED_PRICING_PROFILES) {
    let profEntry = profileBySlug.get(seedProf.slug);
    if (!profEntry) {
      const { data: createdProf, error: insProfErr } = await db
        .from("pricing_profiles")
        .insert({
          organization_id: organizationId,
          slug: seedProf.slug,
          name: seedProf.name,
          description: seedProf.description ?? null,
          family: seedProf.family,
          is_system_default: true,
          is_active: true,
          created_by: actorUserId ?? null,
        })
        .select("id, current_published_version_id")
        .single();

      if (insProfErr || !createdProf) {
        const { data: reread } = await db
          .from("pricing_profiles")
          .select("id, current_published_version_id")
          .eq("organization_id", organizationId)
          .eq("slug", seedProf.slug)
          .single();
        if (!reread) {
          throw new PricingApiError(
            500,
            "SEED_PROFILE_FAILED",
            insProfErr?.message || "Falha ao inicializar perfil padrão."
          );
        }
        profEntry = {
          id: String(reread.id),
          current_published_version_id: reread.current_published_version_id
            ? String(reread.current_published_version_id)
            : null,
        };
      } else {
        profEntry = { id: String(createdProf.id), current_published_version_id: null };
      }
      profileBySlug.set(seedProf.slug, profEntry);
    }

    if (profEntry.current_published_version_id) {
      continue;
    }

    const { data: existingProfV1 } = await db
      .from("pricing_profile_versions")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("profile_id", profEntry.id)
      .eq("version_number", 1)
      .maybeSingle();

    let profVerId: string;
    if (existingProfV1?.id) {
      profVerId = String(existingProfV1.id);
    } else {
      const targetFormulaVerId =
        (seedProf.formulaVersionId &&
          formulaVersionIdBySeedId.get(seedProf.formulaVersionId)) ||
        fallbackFormulaVerId;

      const { data: createdPVer, error: pVerErr } = await db
        .from("pricing_profile_versions")
        .insert({
          organization_id: organizationId,
          profile_id: profEntry.id,
          version_number: 1,
          status: "published",
          formula_version_id: targetFormulaVerId,
          cost_type: seedProf.costType,
          ipi_type: seedProf.ipiType,
          parameters: seedProf.parameters,
          change_notes: "Seed oficial inicial da empresa",
          created_by: actorUserId ?? null,
          published_by: actorUserId ?? null,
          published_at: nowIso,
        })
        .select("id")
        .single();

      if (pVerErr || !createdPVer) {
        throw new PricingApiError(
          500,
          "SEED_PROFILE_VER_FAILED",
          pVerErr?.message || "Falha ao criar v1 do perfil padrão."
        );
      }
      profVerId = String(createdPVer.id);
    }

    await db
      .from("pricing_profiles")
      .update({ current_published_version_id: profVerId })
      .eq("organization_id", organizationId)
      .eq("id", profEntry.id);
  }

  // 1.3 Regras configuráveis iniciais de faixa (ML e Shopee) por organização
  const { data: existingRules } = await db
    .from("pricing_marketplace_fee_rules")
    .select("platform, seller_id")
    .eq("organization_id", organizationId);

  const ruleSetKeys = new Set(
    (existingRules ?? []).map((r: any) => `${r.platform}:${r.seller_id || ""}`)
  );
  const seedFeeRules = createDefaultSeedMarketplaceFeeRules();

  for (const platform of ["mercadolivre", "shopee"] as const) {
    if (!ruleSetKeys.has(`${platform}:`)) {
      const rule = seedFeeRules[platform];
      await db.from("pricing_marketplace_fee_rules").insert({
        organization_id: organizationId,
        platform,
        seller_id: "",
        name: rule.name,
        tiers: rule.tiers,
        is_active: true,
        updated_by: actorUserId ?? null,
      });
    }
  }
}

// ============================================================================
// 2. LEITURA E GESTÃO VERSIONADA DE PERFIS E FÓRMULAS (IMUTABILIDADE GARANTIDA)
// ============================================================================

export interface PersistedFormulaWithVersions {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  familyHint: PricingFamily;
  isSystemDefault: boolean;
  isActive: boolean;
  currentPublishedVersionId: string | null;
  publishedDefinition: PricingFormulaDefinition | null;
  latestDraftDefinition: (PricingFormulaDefinition & { versionRowId: string }) | null;
  versions: Array<{
    id: string;
    versionNumber: number;
    status: "draft" | "published" | "archived";
    changeNotes: string | null;
    publishedAt: string | null;
    createdAt: string;
  }>;
}

export interface PersistedProfileWithVersions {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  family: PricingFamily;
  isSystemDefault: boolean;
  isActive: boolean;
  validFrom: string | null;
  validTo: string | null;
  currentPublishedVersionId: string | null;
  publishedProfileVersionRowId: string | null;
  publishedFormulaVersionRowId: string | null;
  publishedDefinition: PricingProfileDefinition | null;
  latestDraftDefinition:
    | (PricingProfileDefinition & {
        versionRowId: string;
        formulaVersionRowId: string;
      })
    | null;
  versions: Array<{
    id: string;
    versionNumber: number;
    status: "draft" | "published" | "archived";
    formulaVersionId: string;
    changeNotes: string | null;
    publishedAt: string | null;
    createdAt: string;
  }>;
}

function mapRowToFormulaDef(
  header: any,
  verRow: any
): PricingFormulaDefinition {
  return {
    id: String(verRow.id),
    slug: String(header.slug),
    name: String(header.name),
    versionNumber: Number(verRow.version_number),
    status: verRow.status,
    isSystemDefault: Boolean(header.is_system_default),
    steps: Array.isArray(verRow.steps_definition) ? verRow.steps_definition : [],
    outputs: verRow.output_bindings,
    reversePriceExpression: verRow.reverse_price_expression ?? null,
  };
}

function mapRowToProfileDef(
  header: any,
  verRow: any
): PricingProfileDefinition {
  return {
    id: String(header.id),
    slug: String(header.slug),
    name: String(header.name),
    description: header.description ?? null,
    versionNumber: Number(verRow.version_number),
    family: header.family as PricingFamily,
    costType: verRow.cost_type,
    ipiType: verRow.ipi_type,
    parameters: verRow.parameters as PricingProfileParameters,
    formulaVersionId: String(verRow.formula_version_id),
    isSystemDefault: Boolean(header.is_system_default),
    isActive: Boolean(header.is_active),
    validFrom: header.valid_from ?? null,
    validTo: header.valid_to ?? null,
  };
}

export async function listOrganizationFormulas(
  db: PricingDbClient,
  organizationId: string
): Promise<PersistedFormulaWithVersions[]> {
  await ensureOrganizationPricingSeed(db, organizationId);

  const [{ data: headers, error: hErr }, { data: versions, error: vErr }] =
    await Promise.all([
      db
        .from("pricing_formulas")
        .select("*")
        .eq("organization_id", organizationId)
        .order("is_system_default", { ascending: false })
        .order("name", { ascending: true }),
      db
        .from("pricing_formula_versions")
        .select("*")
        .eq("organization_id", organizationId)
        .order("version_number", { ascending: false }),
    ]);

  if (hErr || vErr) {
    throw new PricingApiError(
      500,
      "DB_ERROR",
      hErr?.message || vErr?.message || "Erro ao listar fórmulas."
    );
  }

  const versionsByFormula = new Map<string, any[]>();
  for (const v of versions ?? []) {
    const fid = String(v.formula_id);
    const arr = versionsByFormula.get(fid) ?? [];
    arr.push(v);
    versionsByFormula.set(fid, arr);
  }

  return (headers ?? []).map((h: any) => {
    const fid = String(h.id);
    const fVers = versionsByFormula.get(fid) ?? [];
    const pubRow =
      fVers.find((v) => String(v.id) === String(h.current_published_version_id)) ??
      fVers.find((v) => v.status === "published") ??
      null;
    const draftRow = fVers.find((v) => v.status === "draft") ?? null;

    return {
      id: fid,
      slug: String(h.slug),
      name: String(h.name),
      description: h.description ?? null,
      familyHint: h.family_hint as PricingFamily,
      isSystemDefault: Boolean(h.is_system_default),
      isActive: Boolean(h.is_active),
      currentPublishedVersionId: h.current_published_version_id
        ? String(h.current_published_version_id)
        : null,
      publishedDefinition: pubRow ? mapRowToFormulaDef(h, pubRow) : null,
      latestDraftDefinition: draftRow
        ? { ...mapRowToFormulaDef(h, draftRow), versionRowId: String(draftRow.id) }
        : null,
      versions: fVers.map((v) => ({
        id: String(v.id),
        versionNumber: Number(v.version_number),
        status: v.status,
        changeNotes: v.change_notes ?? null,
        publishedAt: v.published_at ?? null,
        createdAt: String(v.created_at),
      })),
    };
  });
}

export async function listOrganizationProfiles(
  db: PricingDbClient,
  organizationId: string
): Promise<PersistedProfileWithVersions[]> {
  await ensureOrganizationPricingSeed(db, organizationId);

  const [{ data: headers, error: hErr }, { data: versions, error: vErr }] =
    await Promise.all([
      db
        .from("pricing_profiles")
        .select("*")
        .eq("organization_id", organizationId)
        .order("is_system_default", { ascending: false })
        .order("name", { ascending: true }),
      db
        .from("pricing_profile_versions")
        .select("*")
        .eq("organization_id", organizationId)
        .order("version_number", { ascending: false }),
    ]);

  if (hErr || vErr) {
    throw new PricingApiError(
      500,
      "DB_ERROR",
      hErr?.message || vErr?.message || "Erro ao listar perfis de precificação."
    );
  }

  const versionsByProfile = new Map<string, any[]>();
  for (const v of versions ?? []) {
    const pid = String(v.profile_id);
    const arr = versionsByProfile.get(pid) ?? [];
    arr.push(v);
    versionsByProfile.set(pid, arr);
  }

  return (headers ?? []).map((h: any) => {
    const pid = String(h.id);
    const pVers = versionsByProfile.get(pid) ?? [];
    const pubRow =
      pVers.find((v) => String(v.id) === String(h.current_published_version_id)) ??
      pVers.find((v) => v.status === "published") ??
      null;
    const draftRow = pVers.find((v) => v.status === "draft") ?? null;

    return {
      id: pid,
      slug: String(h.slug),
      name: String(h.name),
      description: h.description ?? null,
      family: h.family as PricingFamily,
      isSystemDefault: Boolean(h.is_system_default),
      isActive: Boolean(h.is_active),
      validFrom: h.valid_from ?? null,
      validTo: h.valid_to ?? null,
      currentPublishedVersionId: h.current_published_version_id
        ? String(h.current_published_version_id)
        : null,
      publishedProfileVersionRowId: pubRow ? String(pubRow.id) : null,
      publishedFormulaVersionRowId: pubRow ? String(pubRow.formula_version_id) : null,
      publishedDefinition: pubRow ? mapRowToProfileDef(h, pubRow) : null,
      latestDraftDefinition: draftRow
        ? {
            ...mapRowToProfileDef(h, draftRow),
            versionRowId: String(draftRow.id),
            formulaVersionRowId: String(draftRow.formula_version_id),
          }
        : null,
      versions: pVers.map((v) => ({
        id: String(v.id),
        versionNumber: Number(v.version_number),
        status: v.status,
        formulaVersionId: String(v.formula_version_id),
        changeNotes: v.change_notes ?? null,
        publishedAt: v.published_at ?? null,
        createdAt: String(v.created_at),
      })),
    };
  });
}

// ============================================================================
// 3. PRÉ-VISUALIZAÇÃO OBRIGATÓRIA DE FÓRMULA (ANTIGO × NOVO) E VERSIONAMENTO
// ============================================================================

export interface FormulaPreviewCaseComparison {
  caseName: string;
  profileSlug: string;
  inputsSummary: string;
  previousResult: {
    netRevenueRs: string | null;
    marginRs: string | null;
    marginPct: string | null;
    isLoss: boolean;
  } | null;
  candidateResult: {
    netRevenueRs: string | null;
    marginRs: string | null;
    marginPct: string | null;
    isLoss: boolean;
  };
  deltaMarginRs: string | null;
  deltaMarginPctPoints: string | null;
}

const PREVIEW_BENCHMARK_CASES = [
  { name: "Dropshipping (Seção 9)", slug: "dropshipping", cost: "129.00", ipi: "0", price: "199.00", fee: "11.5", ship: "6.75" },
  { name: "Nacional Revenda (Seção 9)", slug: "nacional_revenda", cost: "58.24", ipi: "0", price: "164.90", fee: "11.5", ship: "20.45" },
  { name: "Simples Nacional (Seção 9)", slug: "simples_nacional", cost: "138.47", ipi: "9.75", price: "293.07", fee: "11.5", ship: "26.25" },
  { name: "Importado por terceiro (Seção 9)", slug: "importado_por_terceiro", cost: "449.68", ipi: "0", price: "789.00", fee: "11.5", ship: "57.28" },
  { name: "CS Fabricado Sem PPB (Seção 9)", slug: "cs_fabricado_sem_ppb", cost: "138.47", ipi: "0", price: "322.37", fee: "16.5", ship: "26.25" },
  { name: "CS importado (Seção 9)", slug: "cs_importado", cost: "15.76", ipi: "3.25", price: "48.80", fee: "11.5", ship: "8.25" },
  { name: "Painel Solar Importado (Seção 9)", slug: "painel_solar_importado", cost: "931.36", ipi: "0", price: "1545.00", fee: "11.5", ship: "126.40" },
];

export function previewFormulaCandidateSideBySide(params: {
  candidateFormula: Pick<
    PricingFormulaDefinition,
    "steps" | "outputs" | "reversePriceExpression"
  >;
  previousFormula?: PricingFormulaDefinition | null;
  customCases?: Array<{
    name: string;
    profileSlug?: string;
    costRs: string;
    ipiPctPoints: string;
    priceRs: string;
    commissionPctPoints: string;
    fixedFeeRs?: string;
    shippingRs?: string;
  }>;
}) {
  const validation = validateFormulaDefinition(params.candidateFormula);
  if (!validation.valid) {
    return {
      valid: false,
      validation,
      comparisons: [] as FormulaPreviewCaseComparison[],
    };
  }

  const candidateFull: PricingFormulaDefinition = {
    id: "preview-candidate",
    slug: "preview_candidate",
    name: "Pré-visualização",
    versionNumber: 1,
    status: "draft",
    isSystemDefault: false,
    steps: params.candidateFormula.steps,
    outputs: params.candidateFormula.outputs,
    reversePriceExpression: params.candidateFormula.reversePriceExpression ?? null,
  };

  const allCases = [
    ...PREVIEW_BENCHMARK_CASES.map((c) => ({
      name: c.name,
      profileSlug: c.slug,
      costRs: c.cost,
      ipiPctPoints: c.ipi,
      priceRs: c.price,
      commissionPctPoints: c.fee,
      fixedFeeRs: "0",
      shippingRs: c.ship,
    })),
    ...(params.customCases ?? []).map((u) => ({
      name: u.name,
      profileSlug: u.profileSlug || "nacional_revenda",
      costRs: u.costRs,
      ipiPctPoints: u.ipiPctPoints,
      priceRs: u.priceRs,
      commissionPctPoints: u.commissionPctPoints,
      fixedFeeRs: u.fixedFeeRs ?? "0",
      shippingRs: u.shippingRs ?? "0",
    })),
  ];

  const comparisons: FormulaPreviewCaseComparison[] = allCases.map((tc) => {
    const refProfile =
      SEED_PRICING_PROFILES.find((p) => p.slug === tc.profileSlug) ??
      SEED_PRICING_PROFILES[0];

    const newRes = calculatePriceToMargin({
      profile: refProfile,
      customFormula: candidateFull,
      priceRs: tc.priceRs,
      skuCost: { costRs: tc.costRs, ipiPctPoints: tc.ipiPctPoints },
      marketplace: {
        commissionPctPoints: tc.commissionPctPoints,
        fixedFeeRs: tc.fixedFeeRs,
        sellerShippingRs: tc.shippingRs,
      },
    });

    const oldRes = params.previousFormula
      ? calculatePriceToMargin({
          profile: refProfile,
          customFormula: params.previousFormula,
          priceRs: tc.priceRs,
          skuCost: { costRs: tc.costRs, ipiPctPoints: tc.ipiPctPoints },
          marketplace: {
            commissionPctPoints: tc.commissionPctPoints,
            fixedFeeRs: tc.fixedFeeRs,
            sellerShippingRs: tc.shippingRs,
          },
        })
      : calculatePriceToMargin({
          profile: refProfile,
          priceRs: tc.priceRs,
          skuCost: { costRs: tc.costRs, ipiPctPoints: tc.ipiPctPoints },
          marketplace: {
            commissionPctPoints: tc.commissionPctPoints,
            fixedFeeRs: tc.fixedFeeRs,
            sellerShippingRs: tc.shippingRs,
          },
        });

    const candSummary =
      newRes.status === "ok"
        ? {
            netRevenueRs: newRes.netRevenueRs,
            marginRs: newRes.marginRs,
            marginPct: newRes.marginPctOnNetRevenue,
            isLoss: newRes.isLoss,
          }
        : { netRevenueRs: null, marginRs: null, marginPct: null, isLoss: true };

    const prevSummary =
      oldRes && oldRes.status === "ok"
        ? {
            netRevenueRs: oldRes.netRevenueRs,
            marginRs: oldRes.marginRs,
            marginPct: oldRes.marginPctOnNetRevenue,
            isLoss: oldRes.isLoss,
          }
        : null;

    const deltaMarginRs =
      prevSummary?.marginRs && candSummary.marginRs
        ? Decimal.from(candSummary.marginRs).sub(prevSummary.marginRs).toFixed(2)
        : null;
    const deltaMarginPctPoints =
      prevSummary?.marginPct && candSummary.marginPct
        ? Decimal.from(candSummary.marginPct).sub(prevSummary.marginPct).toFixed(2)
        : null;

    return {
      caseName: tc.name,
      profileSlug: refProfile.slug,
      inputsSummary: `Custo R$ ${tc.costRs} | IPI ${tc.ipiPctPoints}% | Preço R$ ${tc.priceRs} | Taxa ${tc.commissionPctPoints}% | Frete R$ ${tc.shippingRs}`,
      previousResult: prevSummary,
      candidateResult: candSummary,
      deltaMarginRs,
      deltaMarginPctPoints,
    };
  });

  return {
    valid: true,
    validation,
    comparisons,
  };
}

export function previewProfileCandidateSideBySide(params: {
  candidateProfile: PricingProfileDefinition;
  candidateFormula: PricingFormulaDefinition | null;
  previousProfile?: PricingProfileDefinition | null;
  previousFormula?: PricingFormulaDefinition | null;
}) {
  const comparisons: FormulaPreviewCaseComparison[] = PREVIEW_BENCHMARK_CASES.map((tc) => {
    const candRes = calculatePriceToMargin({
      profile: params.candidateProfile,
      customFormula: params.candidateFormula ?? undefined,
      priceRs: tc.price,
      skuCost: { costRs: tc.cost, ipiPctPoints: tc.ipi },
      marketplace: {
        commissionPctPoints: tc.fee,
        fixedFeeRs: "0",
        sellerShippingRs: tc.ship,
      },
    });

    const prevRes = params.previousProfile
      ? calculatePriceToMargin({
          profile: params.previousProfile,
          customFormula: params.previousFormula ?? undefined,
          priceRs: tc.price,
          skuCost: { costRs: tc.cost, ipiPctPoints: tc.ipi },
          marketplace: {
            commissionPctPoints: tc.fee,
            fixedFeeRs: "0",
            sellerShippingRs: tc.ship,
          },
        })
      : null;

    const candSummary =
      candRes.status === "ok"
        ? {
            netRevenueRs: candRes.netRevenueRs,
            marginRs: candRes.marginRs,
            marginPct: candRes.marginPctOnNetRevenue,
            isLoss: candRes.isLoss,
          }
        : { netRevenueRs: null, marginRs: null, marginPct: null, isLoss: true };

    const prevSummary =
      prevRes && prevRes.status === "ok"
        ? {
            netRevenueRs: prevRes.netRevenueRs,
            marginRs: prevRes.marginRs,
            marginPct: prevRes.marginPctOnNetRevenue,
            isLoss: prevRes.isLoss,
          }
        : null;

    const deltaMarginRs =
      prevSummary?.marginRs && candSummary.marginRs
        ? Decimal.from(candSummary.marginRs).sub(prevSummary.marginRs).toFixed(2)
        : null;
    const deltaMarginPctPoints =
      prevSummary?.marginPct && candSummary.marginPct
        ? Decimal.from(candSummary.marginPct).sub(prevSummary.marginPct).toFixed(2)
        : null;

    return {
      caseName: tc.name,
      profileSlug: params.candidateProfile.slug,
      inputsSummary: `Custo R$ ${tc.cost} | IPI ${tc.ipi}% | Preço R$ ${tc.price} | Taxa ${tc.fee}% | Frete R$ ${tc.ship}`,
      previousResult: prevSummary,
      candidateResult: candSummary,
      deltaMarginRs,
      deltaMarginPctPoints,
    };
  });

  const valid = comparisons.every((c) => c.candidateResult.netRevenueRs !== null);
  return {
    valid,
    comparisons,
  };
}

export async function saveFormulaDraftVersion(params: {
  db: PricingDbClient;
  tenant: PricingTenantAuthContext;
  formulaId?: string;
  slug?: string;
  name: string;
  description?: string | null;
  familyHint?: PricingFamily;
  steps: PricingFormulaDefinition["steps"];
  outputs: PricingFormulaDefinition["outputs"];
  reversePriceExpression?: string | null;
  changeNotes?: string | null;
}): Promise<{ formulaId: string; draftVersionId: string; versionNumber: number }> {
  const { db, tenant } = params;
  const validation = validateFormulaDefinition({
    steps: params.steps,
    outputs: params.outputs,
    reversePriceExpression: params.reversePriceExpression ?? null,
  });

  if (!validation.valid) {
    const firstErr = validation.issues.find((i) => i.severity === "error");
    throw new PricingApiError(
      400,
      "INVALID_FORMULA",
      firstErr?.message || "A fórmula contém erros de validação."
    );
  }

  let targetFormulaId = params.formulaId;

  if (targetFormulaId) {
    const { data: existingHeader } = await db
      .from("pricing_formulas")
      .select("id, organization_id")
      .eq("organization_id", tenant.organizationId)
      .eq("id", targetFormulaId)
      .maybeSingle();

    if (!existingHeader) {
      throw new PricingApiError(
        404,
        "FORMULA_NOT_FOUND",
        "Fórmula não encontrada nesta organização."
      );
    }

    await db
      .from("pricing_formulas")
      .update({
        name: params.name.trim(),
        description: params.description ?? null,
      })
      .eq("organization_id", tenant.organizationId)
      .eq("id", targetFormulaId);
  } else {
    const rawSlug =
      (params.slug || params.name)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 70) || `formula_${Date.now()}`;

    const { data: createdHeader, error: hErr } = await db
      .from("pricing_formulas")
      .insert({
        organization_id: tenant.organizationId,
        slug: rawSlug,
        name: params.name.trim(),
        description: params.description ?? null,
        family_hint: params.familyHint ?? "custom",
        is_system_default: false,
        is_active: true,
        created_by: tenant.userId,
      })
      .select("id")
      .single();

    if (hErr || !createdHeader) {
      throw new PricingApiError(
        400,
        "CREATE_FORMULA_FAILED",
        hErr?.message || "Não foi possível criar a fórmula (verifique se o identificador já existe)."
      );
    }
    targetFormulaId = String(createdHeader.id);
  }

  const { data: allVersions } = await db
    .from("pricing_formula_versions")
    .select("id, version_number, status")
    .eq("organization_id", tenant.organizationId)
    .eq("formula_id", targetFormulaId)
    .order("version_number", { ascending: false });

  const existingDraft = (allVersions ?? []).find((v: any) => v.status === "draft");
  const maxVersion = (allVersions ?? []).reduce(
    (max: number, v: any) => Math.max(max, Number(v.version_number || 0)),
    0
  );

  let draftVersionId: string;
  let versionNumber: number;

  // NUNCA toca em versões `published` ou `archived`; atualiza apenas um `draft` aberto ou cria `maxVersion + 1`!
  if (existingDraft) {
    draftVersionId = String(existingDraft.id);
    versionNumber = Number(existingDraft.version_number);
    const { error: updErr } = await db
      .from("pricing_formula_versions")
      .update({
        steps_definition: params.steps,
        output_bindings: params.outputs,
        reverse_price_expression: params.reversePriceExpression ?? null,
        change_notes: params.changeNotes ?? null,
      })
      .eq("organization_id", tenant.organizationId)
      .eq("id", draftVersionId)
      .eq("status", "draft");

    if (updErr) {
      throw new PricingApiError(
        500,
        "DRAFT_UPDATE_FAILED",
        `Falha ao salvar rascunho da fórmula: ${updErr.message}`
      );
    }
  } else {
    versionNumber = maxVersion + 1;
    const { data: insertedVer, error: insErr } = await db
      .from("pricing_formula_versions")
      .insert({
        organization_id: tenant.organizationId,
        formula_id: targetFormulaId,
        version_number: versionNumber,
        status: "draft",
        steps_definition: params.steps,
        output_bindings: params.outputs,
        reverse_price_expression: params.reversePriceExpression ?? null,
        change_notes: params.changeNotes ?? null,
        created_by: tenant.userId,
      })
      .select("id")
      .single();

    if (insErr || !insertedVer) {
      throw new PricingApiError(
        500,
        "DRAFT_CREATE_FAILED",
        insErr?.message || "Falha ao criar nova versão de rascunho da fórmula."
      );
    }
    draftVersionId = String(insertedVer.id);
  }

  await recordPricingAuditLog(db, {
    tenant,
    actionType: "formula_draft_saved",
    entityType: "pricing_formula_versions",
    entityId: draftVersionId,
    afterState: { formulaId: targetFormulaId, versionNumber },
  });

  return { formulaId: targetFormulaId, draftVersionId, versionNumber };
}

export async function publishFormulaVersion(params: {
  db: PricingDbClient;
  tenant: PricingTenantAuthContext;
  formulaId: string;
  draftVersionId?: string;
  previewConfirmed?: boolean;
}): Promise<{
  formulaId: string;
  publishedVersionId: string;
  versionNumber: number;
  preview: ReturnType<typeof previewFormulaCandidateSideBySide>;
}> {
  const { db, tenant, formulaId } = params;

  if (!params.previewConfirmed) {
    throw new PricingApiError(
      400,
      "PREVIEW_CONFIRMATION_REQUIRED",
      "A publicação de versão de fórmula exige pré-visualização comparativa confirmada (previewConfirmed: true)."
    );
  }

  const { data: header } = await db
    .from("pricing_formulas")
    .select("*")
    .eq("organization_id", tenant.organizationId)
    .eq("id", formulaId)
    .maybeSingle();

  if (!header) {
    throw new PricingApiError(404, "FORMULA_NOT_FOUND", "Fórmula não encontrada nesta organização.");
  }

  let draftQuery = db
    .from("pricing_formula_versions")
    .select("*")
    .eq("organization_id", tenant.organizationId)
    .eq("formula_id", formulaId)
    .eq("status", "draft");

  if (params.draftVersionId) {
    draftQuery = draftQuery.eq("id", params.draftVersionId);
  } else {
    draftQuery = draftQuery.order("version_number", { ascending: false }).limit(1);
  }

  const { data: draftRow } = await draftQuery.maybeSingle();
  if (!draftRow) {
    throw new PricingApiError(
      400,
      "NO_DRAFT_TO_PUBLISH",
      "Não há rascunho pendente para publicar nesta fórmula."
    );
  }

  // Pré-visualização e validação obrigatórias antes de publicar
  let previousDef: PricingFormulaDefinition | null = null;
  if (header.current_published_version_id) {
    const { data: prevRow } = await db
      .from("pricing_formula_versions")
      .select("*")
      .eq("organization_id", tenant.organizationId)
      .eq("id", header.current_published_version_id)
      .maybeSingle();
    if (prevRow) {
      previousDef = mapRowToFormulaDef(header, prevRow);
    }
  }

  const preview = previewFormulaCandidateSideBySide({
    candidateFormula: {
      steps: draftRow.steps_definition,
      outputs: draftRow.output_bindings,
      reversePriceExpression: draftRow.reverse_price_expression ?? null,
    },
    previousFormula: previousDef,
  });

  if (!preview.valid) {
    const errMsg =
      preview.validation.issues.find((i) => i.severity === "error")?.message ||
      "A fórmula reprovou na validação de segurança/sintaxe.";
    throw new PricingApiError(400, "INVALID_FORMULA", errMsg);
  }

  const nowIso = new Date().toISOString();
  const { error: pubErr } = await db
    .from("pricing_formula_versions")
    .update({
      status: "published",
      published_by: tenant.userId,
      published_at: nowIso,
      validation_preview_snapshot: {
        comparedAt: nowIso,
        comparisons: preview.comparisons,
      },
    })
    .eq("organization_id", tenant.organizationId)
    .eq("id", draftRow.id)
    .eq("status", "draft");

  if (pubErr) {
    throw new PricingApiError(
      500,
      "PUBLISH_FORMULA_FAILED",
      `Erro ao publicar versão da fórmula: ${pubErr.message}`
    );
  }

  if (header.current_published_version_id) {
    await db
      .from("pricing_formula_versions")
      .update({ status: "archived" })
      .eq("organization_id", tenant.organizationId)
      .eq("id", header.current_published_version_id)
      .eq("status", "published");
  }

  await db
    .from("pricing_formulas")
    .update({ current_published_version_id: draftRow.id })
    .eq("organization_id", tenant.organizationId)
    .eq("id", formulaId);

  await recordPricingAuditLog(db, {
    tenant,
    actionType: "formula_version_published",
    entityType: "pricing_formula_versions",
    entityId: String(draftRow.id),
    beforeState: { previousPublishedVersionId: header.current_published_version_id ?? null },
    afterState: {
      formulaId,
      publishedVersionId: String(draftRow.id),
      versionNumber: Number(draftRow.version_number),
    },
    metadata: {
      previewConfirmed: true,
      previewCasesCount: preview.comparisons.length,
    },
  });

  return {
    formulaId,
    publishedVersionId: String(draftRow.id),
    versionNumber: Number(draftRow.version_number),
    preview,
  };
}

export async function saveProfileDraftVersion(params: {
  db: PricingDbClient;
  tenant: PricingTenantAuthContext;
  profileId?: string;
  duplicateFromProfileId?: string;
  slug?: string;
  name: string;
  description?: string | null;
  family: PricingFamily;
  costType: PricingProfileDefinition["costType"];
  ipiType: PricingProfileDefinition["ipiType"];
  formulaVersionId?: string | null;
  parameters: PricingProfileParameters;
  validFrom?: string | null;
  validTo?: string | null;
  changeNotes?: string | null;
}): Promise<{ profileId: string; draftVersionId: string; versionNumber: number }> {
  const { db, tenant } = params;
  await ensureOrganizationPricingSeed(db, tenant.organizationId, tenant.userId);

  // Resolve `formulaVersionId` garantindo que pertence à mesma organização!
  let resolvedFormulaVerId = params.formulaVersionId ?? null;
  if (resolvedFormulaVerId) {
    const { data: fvCheck } = await db
      .from("pricing_formula_versions")
      .select("id")
      .eq("organization_id", tenant.organizationId)
      .eq("id", resolvedFormulaVerId)
      .maybeSingle();

    if (!fvCheck) {
      throw new PricingApiError(
        404,
        "FORMULA_VERSION_NOT_FOUND",
        "Versão de fórmula informada não pertence a esta organização."
      );
    }
  } else if (params.duplicateFromProfileId) {
    const { data: srcProf } = await db
      .from("pricing_profiles")
      .select("current_published_version_id")
      .eq("organization_id", tenant.organizationId)
      .eq("id", params.duplicateFromProfileId)
      .maybeSingle();

    if (!srcProf) {
      throw new PricingApiError(
        404,
        "SOURCE_PROFILE_NOT_FOUND",
        "Perfil de origem para duplicação não encontrado nesta organização."
      );
    }
    if (srcProf.current_published_version_id) {
      const { data: srcVer } = await db
        .from("pricing_profile_versions")
        .select("formula_version_id")
        .eq("organization_id", tenant.organizationId)
        .eq("id", srcProf.current_published_version_id)
        .maybeSingle();
      resolvedFormulaVerId = srcVer?.formula_version_id
        ? String(srcVer.formula_version_id)
        : null;
    }
  }

  if (!resolvedFormulaVerId) {
    const defaultSlug =
      params.family === "ttd_478"
        ? "ttd_478_padrao"
        : params.parameters.creditoPresumidoTipo === "pontos_percentuais_sobre_venda_sem_ipi"
        ? "cs_importado_padrao"
        : "cs_fabricado_padrao";

    const { data: defFormula } = await db
      .from("pricing_formulas")
      .select("current_published_version_id")
      .eq("organization_id", tenant.organizationId)
      .eq("slug", defaultSlug)
      .maybeSingle();

    if (!defFormula?.current_published_version_id) {
      throw new PricingApiError(
        400,
        "MISSING_FORMULA_VERSION",
        "Não foi possível localizar uma versão de fórmula padrão para este perfil."
      );
    }
    resolvedFormulaVerId = String(defFormula.current_published_version_id);
  }

  let targetProfileId = params.profileId;

  if (targetProfileId) {
    const { data: existingProf } = await db
      .from("pricing_profiles")
      .select("id")
      .eq("organization_id", tenant.organizationId)
      .eq("id", targetProfileId)
      .maybeSingle();

    if (!existingProf) {
      throw new PricingApiError(
        404,
        "PROFILE_NOT_FOUND",
        "Perfil de precificação não encontrado nesta organização."
      );
    }

    await db
      .from("pricing_profiles")
      .update({
        name: params.name.trim(),
        description: params.description ?? null,
        valid_from: params.validFrom ?? null,
        valid_to: params.validTo ?? null,
      })
      .eq("organization_id", tenant.organizationId)
      .eq("id", targetProfileId);
  } else {
    const rawSlug =
      (params.slug || params.name)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 70) || `perfil_${Date.now()}`;

    const { data: createdProf, error: cErr } = await db
      .from("pricing_profiles")
      .insert({
        organization_id: tenant.organizationId,
        slug: rawSlug,
        name: params.name.trim(),
        description: params.description ?? null,
        family: params.family,
        is_system_default: false,
        is_active: true,
        valid_from: params.validFrom ?? null,
        valid_to: params.validTo ?? null,
        created_by: tenant.userId,
      })
      .select("id")
      .single();

    if (cErr || !createdProf) {
      throw new PricingApiError(
        400,
        "CREATE_PROFILE_FAILED",
        cErr?.message || "Erro ao criar perfil (verifique se o nome/slug já existe)."
      );
    }
    targetProfileId = String(createdProf.id);
  }

  const { data: allVers } = await db
    .from("pricing_profile_versions")
    .select("id, version_number, status")
    .eq("organization_id", tenant.organizationId)
    .eq("profile_id", targetProfileId)
    .order("version_number", { ascending: false });

  const existingDraft = (allVers ?? []).find((v: any) => v.status === "draft");
  const maxVersion = (allVers ?? []).reduce(
    (max: number, v: any) => Math.max(max, Number(v.version_number || 0)),
    0
  );

  let draftVersionId: string;
  let versionNumber: number;

  if (existingDraft) {
    draftVersionId = String(existingDraft.id);
    versionNumber = Number(existingDraft.version_number);
    const { error: uErr } = await db
      .from("pricing_profile_versions")
      .update({
        formula_version_id: resolvedFormulaVerId,
        cost_type: params.costType,
        ipi_type: params.ipiType,
        parameters: params.parameters,
        change_notes: params.changeNotes ?? null,
      })
      .eq("organization_id", tenant.organizationId)
      .eq("id", draftVersionId)
      .eq("status", "draft");

    if (uErr) {
      throw new PricingApiError(
        500,
        "PROFILE_DRAFT_UPDATE_FAILED",
        `Falha ao atualizar rascunho do perfil: ${uErr.message}`
      );
    }
  } else {
    versionNumber = maxVersion + 1;
    const { data: insVer, error: iErr } = await db
      .from("pricing_profile_versions")
      .insert({
        organization_id: tenant.organizationId,
        profile_id: targetProfileId,
        version_number: versionNumber,
        status: "draft",
        formula_version_id: resolvedFormulaVerId,
        cost_type: params.costType,
        ipi_type: params.ipiType,
        parameters: params.parameters,
        change_notes: params.changeNotes ?? null,
        created_by: tenant.userId,
      })
      .select("id")
      .single();

    if (iErr || !insVer) {
      throw new PricingApiError(
        500,
        "PROFILE_DRAFT_CREATE_FAILED",
        iErr?.message || "Falha ao criar nova versão em rascunho do perfil."
      );
    }
    draftVersionId = String(insVer.id);
  }

  await recordPricingAuditLog(db, {
    tenant,
    actionType: "profile_draft_saved",
    entityType: "pricing_profile_versions",
    entityId: draftVersionId,
    afterState: { profileId: targetProfileId, versionNumber },
  });

  return { profileId: targetProfileId, draftVersionId, versionNumber };
}

export async function publishOrManageProfile(params: {
  db: PricingDbClient;
  tenant: PricingTenantAuthContext;
  profileId: string;
  action: "publish_draft" | "activate" | "deactivate" | "rollback_to_version";
  targetVersionId?: string;
  previewConfirmed?: boolean;
}): Promise<{
  profileId: string;
  currentPublishedVersionId: string | null;
  versionNumber?: number;
  preview?: ReturnType<typeof previewProfileCandidateSideBySide>;
}> {
  const { db, tenant, profileId, action } = params;

  const { data: header } = await db
    .from("pricing_profiles")
    .select("*")
    .eq("organization_id", tenant.organizationId)
    .eq("id", profileId)
    .maybeSingle();

  if (!header) {
    throw new PricingApiError(404, "PROFILE_NOT_FOUND", "Perfil não encontrado nesta organização.");
  }

  if (action === "activate" || action === "deactivate") {
    const nextActive = action === "activate";
    await db
      .from("pricing_profiles")
      .update({ is_active: nextActive })
      .eq("organization_id", tenant.organizationId)
      .eq("id", profileId);

    await recordPricingAuditLog(db, {
      tenant,
      actionType: "profile_toggled",
      entityType: "pricing_profiles",
      entityId: profileId,
      beforeState: { is_active: Boolean(header.is_active) },
      afterState: { is_active: nextActive },
    });

    return {
      profileId,
      currentPublishedVersionId: header.current_published_version_id
        ? String(header.current_published_version_id)
        : null,
    };
  }

  if (!params.previewConfirmed) {
    throw new PricingApiError(
      400,
      "PREVIEW_CONFIRMATION_REQUIRED",
      "A publicação ou restauração de versão de perfil exige pré-visualização comparativa confirmada (previewConfirmed: true)."
    );
  }

  const resolveFormulaDefForVersion = async (
    formulaVersionRowId: string
  ): Promise<PricingFormulaDefinition> => {
    const { data: fVer } = await db
      .from("pricing_formula_versions")
      .select("*")
      .eq("organization_id", tenant.organizationId)
      .eq("id", formulaVersionRowId)
      .maybeSingle();

    if (!fVer) {
      throw new PricingApiError(
        400,
        "FORMULA_VERSION_NOT_FOUND",
        "A versão de fórmula vinculada ao perfil não existe nesta organização."
      );
    }

    const { data: fHdr } = await db
      .from("pricing_formulas")
      .select("*")
      .eq("organization_id", tenant.organizationId)
      .eq("id", fVer.formula_id)
      .maybeSingle();

    if (!fHdr) {
      throw new PricingApiError(
        400,
        "FORMULA_NOT_FOUND",
        "A fórmula vinculada ao perfil não foi encontrada nesta organização."
      );
    }

    return mapRowToFormulaDef(fHdr, fVer);
  };

  let previousProfileDef: PricingProfileDefinition | null = null;
  let previousFormulaDef: PricingFormulaDefinition | null = null;
  if (header.current_published_version_id) {
    const { data: prevVerRow } = await db
      .from("pricing_profile_versions")
      .select("*")
      .eq("organization_id", tenant.organizationId)
      .eq("profile_id", profileId)
      .eq("id", header.current_published_version_id)
      .maybeSingle();
    if (prevVerRow) {
      previousProfileDef = mapRowToProfileDef(header, prevVerRow);
      previousFormulaDef = await resolveFormulaDefForVersion(
        String(prevVerRow.formula_version_id)
      );
    }
  }

  const nowIso = new Date().toISOString();

  if (action === "rollback_to_version") {
    if (!params.targetVersionId) {
      throw new PricingApiError(
        400,
        "MISSING_TARGET_VERSION",
        "Informe a versão histórica de destino para restaurar."
      );
    }

    const { data: targetVer } = await db
      .from("pricing_profile_versions")
      .select("*")
      .eq("organization_id", tenant.organizationId)
      .eq("profile_id", profileId)
      .eq("id", params.targetVersionId)
      .maybeSingle();

    if (!targetVer) {
      throw new PricingApiError(
        404,
        "VERSION_NOT_FOUND",
        "Versão histórica do perfil não encontrada nesta organização."
      );
    }

    const candFormulaDef = await resolveFormulaDefForVersion(
      String(targetVer.formula_version_id)
    );
    const preview = previewProfileCandidateSideBySide({
      candidateProfile: mapRowToProfileDef(header, targetVer),
      candidateFormula: candFormulaDef,
      previousProfile: previousProfileDef,
      previousFormula: previousFormulaDef,
    });

    if (!preview.valid) {
      throw new PricingApiError(
        400,
        "INVALID_PROFILE_PREVIEW",
        "A versão do perfil reprovou na pré-visualização comparativa."
      );
    }

    const { data: allVers } = await db
      .from("pricing_profile_versions")
      .select("version_number")
      .eq("organization_id", tenant.organizationId)
      .eq("profile_id", profileId);

    const maxVer = (allVers ?? []).reduce(
      (m: number, v: any) => Math.max(m, Number(v.version_number || 0)),
      0
    );
    const nextVerNumber = maxVer + 1;

    // Rollback imutável: cria uma NOVA versão publicada `max + 1` copiando os parâmetros da versão anterior
    const { data: restoredVer, error: rErr } = await db
      .from("pricing_profile_versions")
      .insert({
        organization_id: tenant.organizationId,
        profile_id: profileId,
        version_number: nextVerNumber,
        status: "published",
        formula_version_id: targetVer.formula_version_id,
        cost_type: targetVer.cost_type,
        ipi_type: targetVer.ipi_type,
        parameters: targetVer.parameters,
        validation_preview_snapshot: {
          comparedAt: nowIso,
          comparisons: preview.comparisons,
        },
        change_notes: `Restaurado a partir da versão v${targetVer.version_number}`,
        created_by: tenant.userId,
        published_by: tenant.userId,
        published_at: nowIso,
      })
      .select("id")
      .single();

    if (rErr || !restoredVer) {
      throw new PricingApiError(
        500,
        "ROLLBACK_FAILED",
        rErr?.message || "Falha ao restaurar versão do perfil."
      );
    }

    if (header.current_published_version_id) {
      await db
        .from("pricing_profile_versions")
        .update({ status: "archived" })
        .eq("organization_id", tenant.organizationId)
        .eq("id", header.current_published_version_id)
        .eq("status", "published");
    }

    await db
      .from("pricing_profiles")
      .update({ current_published_version_id: restoredVer.id })
      .eq("organization_id", tenant.organizationId)
      .eq("id", profileId);

    await recordPricingAuditLog(db, {
      tenant,
      actionType: "profile_version_published",
      entityType: "pricing_profile_versions",
      entityId: String(restoredVer.id),
      beforeState: { previousPublishedVersionId: header.current_published_version_id ?? null },
      afterState: {
        profileId,
        publishedVersionId: String(restoredVer.id),
        restoredFromVersionNumber: Number(targetVer.version_number),
        versionNumber: nextVerNumber,
      },
      metadata: {
        previewConfirmed: true,
        previewCasesCount: preview.comparisons.length,
      },
    });

    return {
      profileId,
      currentPublishedVersionId: String(restoredVer.id),
      versionNumber: nextVerNumber,
      preview,
    };
  }

  // `publish_draft`
  let draftQuery = db
    .from("pricing_profile_versions")
    .select("*")
    .eq("organization_id", tenant.organizationId)
    .eq("profile_id", profileId)
    .eq("status", "draft");

  if (params.targetVersionId) {
    draftQuery = draftQuery.eq("id", params.targetVersionId);
  } else {
    draftQuery = draftQuery.order("version_number", { ascending: false }).limit(1);
  }

  const { data: draftRow } = await draftQuery.maybeSingle();
  if (!draftRow) {
    throw new PricingApiError(
      400,
      "NO_DRAFT_TO_PUBLISH",
      "Não existe rascunho pendente para publicar neste perfil."
    );
  }

  const candFormulaDef = await resolveFormulaDefForVersion(
    String(draftRow.formula_version_id)
  );
  const preview = previewProfileCandidateSideBySide({
    candidateProfile: mapRowToProfileDef(header, draftRow),
    candidateFormula: candFormulaDef,
    previousProfile: previousProfileDef,
    previousFormula: previousFormulaDef,
  });

  if (!preview.valid) {
    throw new PricingApiError(
      400,
      "INVALID_PROFILE_PREVIEW",
      "O rascunho do perfil reprovou na pré-visualização comparativa."
    );
  }

  const { error: pubErr } = await db
    .from("pricing_profile_versions")
    .update({
      status: "published",
      published_by: tenant.userId,
      published_at: nowIso,
      validation_preview_snapshot: {
        comparedAt: nowIso,
        comparisons: preview.comparisons,
      },
    })
    .eq("organization_id", tenant.organizationId)
    .eq("id", draftRow.id)
    .eq("status", "draft");

  if (pubErr) {
    throw new PricingApiError(
      500,
      "PUBLISH_PROFILE_FAILED",
      `Erro ao publicar versão do perfil: ${pubErr.message}`
    );
  }

  if (header.current_published_version_id) {
    await db
      .from("pricing_profile_versions")
      .update({ status: "archived" })
      .eq("organization_id", tenant.organizationId)
      .eq("id", header.current_published_version_id)
      .eq("status", "published");
  }

  await db
    .from("pricing_profiles")
    .update({ current_published_version_id: draftRow.id })
    .eq("organization_id", tenant.organizationId)
    .eq("id", profileId);

  await recordPricingAuditLog(db, {
    tenant,
    actionType: "profile_version_published",
    entityType: "pricing_profile_versions",
    entityId: String(draftRow.id),
    beforeState: { previousPublishedVersionId: header.current_published_version_id ?? null },
    afterState: {
      profileId,
      publishedVersionId: String(draftRow.id),
      versionNumber: Number(draftRow.version_number),
    },
    metadata: {
      previewConfirmed: true,
      previewCasesCount: preview.comparisons.length,
    },
  });

  return {
    profileId,
    currentPublishedVersionId: String(draftRow.id),
    versionNumber: Number(draftRow.version_number),
    preview,
  };
}

// ============================================================================
// 4. LISTAGEM UNIFICADA DE ANÚNCIOS (ML + SHOPEE), DEDUPLICADA E PAGINADA
// ============================================================================

export type SemaphoreColor = "green" | "yellow" | "red" | "loss" | "pending";

export interface PricingListingRowDto {
  canonicalListingKey: string;
  visualGroupKey: string;
  platform: "mercadolivre" | "shopee";
  sellerId: string;
  storeName: string;
  externalItemId: string;
  externalVariationId: string;
  variationName: string | null;
  variationPendingSync: boolean;
  sku: string | null;
  title: string;
  thumbnailUrl: string | null;
  permalink: string | null;
  listingTypeLabel: string;
  status: string;
  lastSyncedAt: string | null;

  baseFullPriceRs: string;
  promoPriceRs: string | null;
  activePriceRs: string;
  selectedPriceRs: string;
  selectedPriceMode: "active_promo" | "base_full";
  hasActivePromotion: boolean;
  promoBadgeLabel: string | null;

  internalProductId: string | null;
  internalProductSku: string | null;
  internalProductName: string | null;

  selectedProfileId: string | null;
  selectedProfileName: string | null;
  selectedProfileVersion: number | null;

  marketplaceInputs: MarketplaceFeeInputs;
  shopeeHistoricalReference:
    | (ShopeeOrdersHistoricalReference & { label: string })
    | null;

  costRs: string | null;
  costOrigin: string | null;
  costUpdatedAt: string | null;
  ipiPctPoints: string | null;
  ipiOrigin: string | null;
  ipiUpdatedAt: string | null;
  hasProtheusDivergence: boolean;

  targetMarginAlert: ListingTargetMarginAlertDto;

  semaphore: SemaphoreColor;
  calculation: ForwardCalculationResult;
}

export type ListingTargetMarginStatus =
  | "none"
  | "on_target"
  | "below_target"
  | "above_target";

export interface ListingTargetMarginAlertDto {
  targetMarginPctPoints: string | null;
  targetMarginHighDeltaPct: string;
  status: ListingTargetMarginStatus;
  diffPctPoints: string | null;
}

export interface ListPricingListingsQuery {
  page?: number;
  pageSize?: number;
  store?: string;
  platform?: "all" | "mercadolivre" | "shopee";
  q?: string;
  sku?: string;
  semaphore?: "all" | SemaphoreColor;
  marginAlert?: "all" | "below_target" | "above_target" | "any_alert";
  onlyPending?: boolean;
  profileId?: string;
}

export function evaluateListingTargetMarginAlert(params: {
  targetMarginPctPoints: string | number | null | undefined;
  targetMarginHighDeltaPct?: string | number | null | undefined;
  calc: ForwardCalculationResult;
}): ListingTargetMarginAlertDto {
  const highDeltaRaw =
    params.targetMarginHighDeltaPct !== null &&
    params.targetMarginHighDeltaPct !== undefined
      ? Number(params.targetMarginHighDeltaPct)
      : 5;
  const highDelta =
    Number.isFinite(highDeltaRaw) && highDeltaRaw >= 0.5 ? highDeltaRaw : 5;

  if (
    params.targetMarginPctPoints === null ||
    params.targetMarginPctPoints === undefined ||
    String(params.targetMarginPctPoints).trim() === ""
  ) {
    return {
      targetMarginPctPoints: null,
      targetMarginHighDeltaPct: highDelta.toFixed(2),
      status: "none",
      diffPctPoints: null,
    };
  }

  const targetNum = Number(params.targetMarginPctPoints);
  if (!Number.isFinite(targetNum) || targetNum < 0) {
    return {
      targetMarginPctPoints: null,
      targetMarginHighDeltaPct: highDelta.toFixed(2),
      status: "none",
      diffPctPoints: null,
    };
  }

  if (
    params.calc.status !== "ok" ||
    params.calc.marginPctOnNetRevenue === null
  ) {
    return {
      targetMarginPctPoints: targetNum.toFixed(2),
      targetMarginHighDeltaPct: highDelta.toFixed(2),
      status: "none",
      diffPctPoints: null,
    };
  }

  const currentMargin = Number(params.calc.marginPctOnNetRevenue);
  if (!Number.isFinite(currentMargin)) {
    return {
      targetMarginPctPoints: targetNum.toFixed(2),
      targetMarginHighDeltaPct: highDelta.toFixed(2),
      status: "none",
      diffPctPoints: null,
    };
  }

  const diff = currentMargin - targetNum;
  let status: ListingTargetMarginStatus = "on_target";
  if (params.calc.isLoss || diff < -0.05) {
    status = "below_target";
  } else if (diff >= highDelta - 0.001) {
    status = "above_target";
  }

  return {
    targetMarginPctPoints: targetNum.toFixed(2),
    targetMarginHighDeltaPct: highDelta.toFixed(2),
    status,
    diffPctPoints: diff.toFixed(2),
  };
}

function classifySemaphore(
  calc: ForwardCalculationResult,
  settings: PricingOrgSettings
): SemaphoreColor {
  if (calc.status === "pending") return "pending";
  if (calc.isLoss || calc.marginPctOnNetRevenue === null) return "loss";

  const pct = Decimal.from(calc.marginPctOnNetRevenue);
  const redMax = Decimal.from(settings.semaphore_red_max_pct);
  const yellowMax = Decimal.from(settings.semaphore_yellow_max_pct);

  if (pct.lt(redMax)) return "red";
  if (pct.lte(yellowMax)) return "yellow";
  return "green";
}

interface InternalRawListingPayload {
  platform: "mercadolivre" | "shopee";
  sellerId: string;
  storeName: string;
  externalItemId: string;
  externalVariationId: string;
  variationName: string | null;
  sku: string | null;
  title: string;
  thumbnailUrl: string | null;
  permalink: string | null;
  listingTypeRaw: string;
  listingTypeLabel: string;
  status: string;
  basePriceRs: string;
  promoPriceRs: string | null;
  saleFeeAmountRs: string;
  saleFeePctPoints: string;
  shippingCostRs: string;
  freeShipping: boolean;
  lastSyncedAt: string | null;
}

export async function loadOrganizationPricingContext(
  db: PricingDbClient,
  organizationId: string
) {
  await ensureOrganizationPricingSeed(db, organizationId);

  const [
    profiles,
    formulas,
    feeRulesRes,
    erpProductsRes,
    erpKitItemsRes,
    erpRollsRes,
    erpLinksRes,
    productCostsRes,
    codeLinksRes,
    listingOverridesRes,
    integrationsRes,
  ] = await Promise.all([
    listOrganizationProfiles(db, organizationId),
    listOrganizationFormulas(db, organizationId),
    db
      .from("pricing_marketplace_fee_rules")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("is_active", true),
    db
      .from("erp_products")
      .select("*")
      .eq("organization_id", organizationId)
      .neq("status", "inactive"),
    db.from("erp_kit_items").select("*").eq("organization_id", organizationId),
    db.from("erp_ppf_rolls").select("*").eq("organization_id", organizationId),
    db.from("erp_listing_links").select("*").eq("organization_id", organizationId),
    db.from("pricing_product_costs").select("*").eq("organization_id", organizationId),
    db
      .from("pricing_code_links")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("link_status", "confirmed"),
    db.from("pricing_listing_overrides").select("*").eq("organization_id", organizationId),
    db
      .from("marketplace_integrations")
      .select("id, platform, seller_id, account_name, is_active, status")
      .eq("organization_id", organizationId),
  ]);

  const enrichedErp = buildEnrichedErpProducts(
    (erpProductsRes.data ?? []) as ErpProduct[],
    (erpRollsRes.data ?? []) as ErpPpfRoll[],
    (erpKitItemsRes.data ?? []) as any[]
  );
  const erpById = new Map(enrichedErp.map((p) => [p.id, p]));

  const productCostByProdId = new Map<string, any>();
  for (const row of productCostsRes.data ?? []) {
    productCostByProdId.set(String(row.product_id), row);
  }

  const confirmedCodeLinkByKey = new Map<string, string>(); // `${system}:${sellerId}:${UPPER(code)}` -> productId
  for (const cl of codeLinksRes.data ?? []) {
    const key = `${cl.external_system}:${cl.seller_id || ""}:${String(
      cl.external_code
    )
      .trim()
      .toUpperCase()}`;
    confirmedCodeLinkByKey.set(key, String(cl.internal_product_id));
  }

  const erpLinkByPlatformItem = new Map<
    string,
    { productId: string; quantityPerSale: string }
  >();
  for (const el of erpLinksRes.data ?? []) {
    const normExt = String(el.external_listing_id || "")
      .trim()
      .toUpperCase();
    const cleanShopee = normExt.includes(".") ? normExt.split(".")[1] : normExt;
    const entry = {
      productId: String(el.product_id),
      quantityPerSale: String(el.quantity_per_sale ?? "1"),
    };
    erpLinkByPlatformItem.set(`${el.platform}:${normExt}`, entry);
    erpLinkByPlatformItem.set(`${el.platform}:${cleanShopee}`, entry);
  }

  const overrideByCanonicalKey = new Map<string, any>();
  for (const ov of listingOverridesRes.data ?? []) {
    overrideByCanonicalKey.set(String(ov.canonical_listing_key), ov);
  }

  const feeRuleByKey = new Map<string, MarketplaceFeeRuleSet>();
  for (const r of feeRulesRes.data ?? []) {
    const key = `${r.platform}:${r.seller_id || ""}`;
    feeRuleByKey.set(key, {
      id: String(r.id),
      platform: r.platform,
      storeKey: r.seller_id ? `${r.platform}:${r.seller_id}` : null,
      name: String(r.name),
      origin: r.platform === "shopee" ? "shopee_store_rule" : "profile_default",
      updatedAt: r.updated_at ? String(r.updated_at) : null,
      tiers: Array.isArray(r.tiers) ? (r.tiers as MarketplaceFeeTier[]) : [],
    });
  }

  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const formulaDefByVersionRowId = new Map<string, PricingFormulaDefinition>();
  for (const f of formulas) {
    if (f.publishedDefinition && f.currentPublishedVersionId) {
      formulaDefByVersionRowId.set(f.currentPublishedVersionId, f.publishedDefinition);
    }
    if (f.latestDraftDefinition) {
      formulaDefByVersionRowId.set(
        f.latestDraftDefinition.versionRowId,
        f.latestDraftDefinition
      );
    }
  }

  const accounts: Array<{
    id: string;
    platform: "mercadolivre" | "shopee";
    seller_id: string;
    account_name: string;
    store_key: string;
  }> = (integrationsRes.data ?? []).map((a: any) => ({
    id: String(a.id),
    platform: a.platform as "mercadolivre" | "shopee",
    seller_id: String(a.seller_id),
    account_name: String(a.account_name),
    store_key: `${a.platform}:${a.seller_id}`,
  }));
  const accountNameByKey = new Map<string, string>(
    accounts.map((a) => [`${a.platform}:${a.seller_id}`, a.account_name])
  );

  return {
    profiles,
    formulas,
    profileById,
    formulaDefByVersionRowId,
    erpProducts: enrichedErp,
    erpById,
    productCostByProdId,
    confirmedCodeLinkByKey,
    erpLinkByPlatformItem,
    overrideByCanonicalKey,
    feeRuleByKey,
    accounts,
    accountNameByKey,
  };
}

function buildErpSnapshotForResolver(
  prodId: string,
  erpById: Map<string, ReturnType<typeof buildEnrichedErpProducts>[number]>,
  productCostByProdId: Map<string, any>
): ErpProductCostSnapshotInput | null {
  const prod = erpById.get(prodId);
  if (!prod) return null;

  const kitComponents: ErpKitComponentCostInput[] | undefined =
    prod.product_type === "kit"
      ? (prod.kit_items ?? []).map((ki) => {
          const comp = erpById.get(ki.component_product_id);
          const compFiscal = productCostByProdId.get(ki.component_product_id);
          const unitCost =
            compFiscal?.cost_amount !== null && compFiscal?.cost_amount !== undefined
              ? String(compFiscal.cost_amount)
              : comp
              ? String(comp.computed_total_cost)
              : null;
          const compIpi =
            compFiscal?.ipi_pct_points !== null && compFiscal?.ipi_pct_points !== undefined
              ? String(compFiscal.ipi_pct_points)
              : null;

          return {
            componentProductId: ki.component_product_id,
            componentSku: comp?.sku ?? ki.component_product_id,
            quantity: String(ki.quantity),
            unitCostRs: unitCost,
            ipiPctPoints: compIpi,
          };
        })
      : undefined;

  return {
    productId: prod.id,
    sku: prod.sku,
    productType: prod.product_type,
    usesPpfRoll: prod.uses_ppf_roll,
    manualCost: String(prod.manual_cost ?? 0),
    extraCost: String(prod.extra_cost ?? 0),
    ppfCalculatedCost: String(prod.ppf_calculated_cost ?? 0),
    computedTotalCost: String(prod.computed_total_cost ?? 0),
    updatedAt: prod.updated_at ?? null,
    kitComponents,
  };
}

export async function listOrganizationPricingListings(params: {
  db: PricingDbClient;
  organizationId: string;
  settings: PricingOrgSettings;
  query: ListPricingListingsQuery;
}) {
  const { db, organizationId, settings, query } = params;
  const ctx = await loadOrganizationPricingContext(db, organizationId);

  // Lê anúncios das tabelas existentes filtrando ESTRITAMENTE por `organization_id` (zero vazamento via service_role!)
  const [mlVarsRes, mlOptsRes, mirrorRes, shopeeOrdersRes] = await Promise.all([
    fetchAllSupabaseRows<any>((from, to) =>
      db
        .from("ml_variations")
        .select("user_product_id, family_id, seller_id, variation_name, sku")
        .eq("organization_id", organizationId)
        .order("user_product_id", { ascending: true })
        .range(from, to)
    ),
    fetchAllSupabaseRows<any>((from, to) =>
      db
        .from("ml_sale_options")
        .select(
          "item_id, user_product_id, family_id, seller_id, title, listing_type_id, base_price, promo_price, active_price, sale_fee_amount, sale_fee_pct, shipping_cost_amount, free_shipping, status, permalink, thumbnail_url, last_synced_at"
        )
        .eq("organization_id", organizationId)
        .neq("status", "closed")
        .order("item_id", { ascending: true })
        .range(from, to)
    ),
    fetchAllSupabaseRows<any>((from, to) =>
      db
        .from("my_listings")
        .select("*")
        .eq("organization_id", organizationId)
        .neq("status", "closed")
        .order("id", { ascending: true })
        .range(from, to)
    ),
    db
      .from("shopee_sales_orders")
      .select(
        "shop_id, item_id, gross_sale_amount, shopee_commission_pct, shopee_commission_amount, shopee_shipping_cost, order_date, status"
      )
      .eq("organization_id", organizationId)
      .neq("status", "cancelled")
      .neq("status", "returned")
      .order("order_date", { ascending: false })
      .limit(1000),
  ]);

  // Agrega média histórica rotulada de pedidos Shopee por `shop_id:item_id`
  const shopeeHistAgg = new Map<
    string,
    { count: number; sumPct: Decimal; sumShip: Decimal; lastDate: string | null }
  >();
  for (const ord of shopeeOrdersRes.data ?? []) {
    const key = `${ord.shop_id || ""}:${ord.item_id || ""}`;
    const gross = Decimal.from(ord.gross_sale_amount ?? 0);
    const commAmt = Decimal.from(ord.shopee_commission_amount ?? 0);
    const pct =
      ord.shopee_commission_pct && Number(ord.shopee_commission_pct) > 0
        ? Decimal.from(ord.shopee_commission_pct)
        : gross.gt(Decimal.ZERO)
        ? commAmt.div(gross).toPctPoints()
        : Decimal.ZERO;
    const ship = Decimal.from(ord.shopee_shipping_cost ?? 0);

    const cur = shopeeHistAgg.get(key) ?? {
      count: 0,
      sumPct: Decimal.ZERO,
      sumShip: Decimal.ZERO,
      lastDate: ord.order_date ? String(ord.order_date) : null,
    };
    cur.count += 1;
    cur.sumPct = cur.sumPct.add(pct);
    cur.sumShip = cur.sumShip.add(ship);
    shopeeHistAgg.set(key, cur);
  }

  const mlVarByUpId = new Map<string, any>();
  for (const v of mlVarsRes.data) {
    mlVarByUpId.set(String(v.user_product_id), v);
  }

  const rawCandidates: Array<RawListingCandidate<InternalRawListingPayload>> = [];

  // 1. Hierarquia Oficial ML (`ml_sale_options`)
  for (const opt of mlOptsRes.data) {
    const sellerId = String(opt.seller_id || "").trim() || "default";
    const v = mlVarByUpId.get(String(opt.user_product_id));
    const sku = v?.sku ? String(v.sku).trim() : null;
    const isPrem =
      String(opt.listing_type_id || "")
        .toLowerCase()
        .includes("gold_pro") ||
      String(opt.listing_type_id || "").toLowerCase() === "premium";

    const identity = buildCanonicalListingIdentity({
      platform: "mercadolivre",
      sellerId,
      rawExternalId: String(opt.item_id),
      familyId: opt.family_id ? String(opt.family_id) : null,
      sku,
    });

    rawCandidates.push({
      identity,
      sourceTable: "ml_sale_options",
      payload: {
        platform: "mercadolivre",
        sellerId,
        storeName:
          ctx.accountNameByKey.get(`mercadolivre:${sellerId}`) || "Mercado Livre",
        externalItemId: identity.externalItemId,
        externalVariationId: "root",
        variationName: v?.variation_name ? String(v.variation_name) : null,
        sku,
        title: String(opt.title || ""),
        thumbnailUrl: opt.thumbnail_url ? String(opt.thumbnail_url) : null,
        permalink: opt.permalink ? String(opt.permalink) : null,
        listingTypeRaw: isPrem ? "premium" : "classic",
        listingTypeLabel: isPrem ? "Premium" : "Clássico",
        status: String(opt.status || "active"),
        basePriceRs: Decimal.from(opt.base_price ?? 0).toFixed(2),
        promoPriceRs:
          opt.promo_price !== null && opt.promo_price !== undefined
            ? Decimal.from(opt.promo_price).toFixed(2)
            : null,
        saleFeeAmountRs: Decimal.from(opt.sale_fee_amount ?? 0).toFixed(2),
        saleFeePctPoints: Decimal.from(opt.sale_fee_pct ?? 0).toFixed(2),
        shippingCostRs: Decimal.from(opt.shipping_cost_amount ?? 0).toFixed(2),
        freeShipping: Boolean(opt.free_shipping),
        lastSyncedAt: opt.last_synced_at ? String(opt.last_synced_at) : null,
      },
    });
  }

  // 2. Espelho `my_listings` (complemento ML legado + todos os anúncios Shopee)
  for (const m of mirrorRes.data) {
    const plat = (String(m.platform || "mercadolivre") === "shopee"
      ? "shopee"
      : "mercadolivre") as "mercadolivre" | "shopee";
    const rawObj = m.raw_data && typeof m.raw_data === "object" ? m.raw_data : {};
    const sellerId =
      (m.seller_id ? String(m.seller_id).trim() : "") ||
      (rawObj.seller_id ? String(rawObj.seller_id).trim() : "") ||
      "default";
    const storeName =
      ctx.accountNameByKey.get(`${plat}:${sellerId}`) ||
      (m.store_name ? String(m.store_name) : "") ||
      (plat === "shopee" ? "Shopee" : "Mercado Livre");
    const parentSku = rawObj.sku ? String(rawObj.sku).trim() : null;

    if (plat === "shopee") {
      const vars = Array.isArray(m.variations) ? m.variations : [];
      if (vars.length > 0) {
        for (const sv of vars) {
          const varId = String(sv.id || sv.name || "v1");
          const varSku = sv.sku ? String(sv.sku).trim() : parentSku;
          const varPrice = Decimal.from(sv.price ?? m.current_price ?? 0);
          const identity = buildCanonicalListingIdentity({
            platform: "shopee",
            sellerId,
            rawExternalId: String(m.external_id),
            variationId: varId,
            sku: varSku,
          });

          rawCandidates.push({
            identity,
            sourceTable: "my_listings",
            payload: {
              platform: "shopee",
              sellerId,
              storeName,
              externalItemId: identity.externalItemId,
              externalVariationId: identity.externalVariationId,
              variationName: sv.name ? String(sv.name) : varId,
              sku: varSku,
              title: sv.name ? `${m.title} — ${sv.name}` : String(m.title || ""),
              thumbnailUrl: m.thumbnail_url ? String(m.thumbnail_url) : null,
              permalink: m.permalink ? String(m.permalink) : null,
              listingTypeRaw: "any",
              listingTypeLabel: "Shopee",
              status: String(m.status || "active"),
              basePriceRs: varPrice.toFixed(2),
              promoPriceRs: null,
              saleFeeAmountRs: Decimal.from(m.sale_fee_amount ?? 0).toFixed(2),
              saleFeePctPoints: Decimal.from(m.sale_fee_pct ?? 20).toFixed(2),
              shippingCostRs: Decimal.from(m.shipping_cost ?? 0).toFixed(2),
              freeShipping: Boolean(m.free_shipping ?? true),
              lastSyncedAt: m.updated_at ? String(m.updated_at) : null,
            },
          });
        }
        continue;
      }

      // Shopee apenas item pai (ex.: sync via API V2 sem `get_model_list`) -> marca variação como pendência!
      const identity = buildCanonicalListingIdentity({
        platform: "shopee",
        sellerId,
        rawExternalId: String(m.external_id),
        sku: parentSku,
        shopeeSourceHasOnlyParentItem: true,
      });

      const curP = Decimal.from(m.current_price ?? 0);
      const origP =
        m.original_price !== null && m.original_price !== undefined
          ? Decimal.from(m.original_price)
          : null;
      const hasPromo = origP !== null && origP.gt(curP) && curP.gt(Decimal.ZERO);

      rawCandidates.push({
        identity,
        sourceTable: "my_listings",
        payload: {
          platform: "shopee",
          sellerId,
          storeName,
          externalItemId: identity.externalItemId,
          externalVariationId: "root",
          variationName: null,
          sku: parentSku,
          title: String(m.title || ""),
          thumbnailUrl: m.thumbnail_url ? String(m.thumbnail_url) : null,
          permalink: m.permalink ? String(m.permalink) : null,
          listingTypeRaw: "any",
          listingTypeLabel: "Shopee",
          status: String(m.status || "active"),
          basePriceRs: hasPromo && origP ? origP.toFixed(2) : curP.toFixed(2),
          promoPriceRs: hasPromo ? curP.toFixed(2) : null,
          saleFeeAmountRs: Decimal.from(m.sale_fee_amount ?? 0).toFixed(2),
          saleFeePctPoints: Decimal.from(m.sale_fee_pct ?? 20).toFixed(2),
          shippingCostRs: Decimal.from(m.shipping_cost ?? 0).toFixed(2),
          freeShipping: Boolean(m.free_shipping ?? true),
          lastSyncedAt: m.updated_at ? String(m.updated_at) : null,
        },
      });
      continue;
    }

    // Espelho ML: entra como candidato e é deduplicado se já existir em `ml_sale_options`
    const isPrem =
      String(m.listing_type || "")
        .toLowerCase()
        .includes("gold_pro") ||
      String(m.listing_type || "").toLowerCase() === "premium";
    const curP = Decimal.from(m.current_price ?? 0);
    const origP =
      m.original_price !== null && m.original_price !== undefined
        ? Decimal.from(m.original_price)
        : null;
    const hasPromo = origP !== null && origP.gt(curP) && curP.gt(Decimal.ZERO);

    const identity = buildCanonicalListingIdentity({
      platform: "mercadolivre",
      sellerId,
      rawExternalId: String(m.external_id),
      familyId: m.family_id ? String(m.family_id) : null,
      sku: parentSku,
    });

    rawCandidates.push({
      identity,
      sourceTable: "my_listings",
      payload: {
        platform: "mercadolivre",
        sellerId,
        storeName,
        externalItemId: identity.externalItemId,
        externalVariationId: "root",
        variationName: rawObj.variation_label ? String(rawObj.variation_label) : null,
        sku: parentSku,
        title: String(m.title || ""),
        thumbnailUrl: m.thumbnail_url ? String(m.thumbnail_url) : null,
        permalink: m.permalink ? String(m.permalink) : null,
        listingTypeRaw: isPrem ? "premium" : "classic",
        listingTypeLabel: isPrem ? "Premium" : "Clássico",
        status: String(m.status || "active"),
        basePriceRs: hasPromo && origP ? origP.toFixed(2) : curP.toFixed(2),
        promoPriceRs: hasPromo ? curP.toFixed(2) : null,
        saleFeeAmountRs: Decimal.from(m.sale_fee_amount ?? 0).toFixed(2),
        saleFeePctPoints: Decimal.from(
          m.sale_fee_pct ?? m.marketplace_commission_pct ?? 12
        ).toFixed(2),
        shippingCostRs: Decimal.from(
          m.shipping_cost ?? m.average_shipping_cost ?? 0
        ).toFixed(2),
        freeShipping: Boolean(m.free_shipping),
        lastSyncedAt: m.updated_at ? String(m.updated_at) : null,
      },
    });
  }

  const deduplicated = deduplicateListingsByCanonicalIdentity(rawCandidates);

  const enrichedRows: PricingListingRowDto[] = [];

  for (const item of deduplicated) {
    const { identity, payload } = item;

    if (
      query.platform &&
      query.platform !== "all" &&
      payload.platform !== query.platform
    ) {
      continue;
    }

    if (
      query.store &&
      query.store !== "all" &&
      !matchesStoreFilter({
        filterRaw: query.store,
        orderPlatform: payload.platform,
        orderSellerId: payload.sellerId,
        orderStoreName: payload.storeName,
        accounts: ctx.accounts as any,
      })
    ) {
      continue;
    }

    if (query.sku && query.sku.trim() !== "") {
      const skuNeedle = query.sku.trim().toLowerCase();
      const listingSku = (payload.sku || "").trim().toLowerCase();
      if (!listingSku || !listingSku.includes(skuNeedle)) continue;
    }

    if (query.q && query.q.trim() !== "") {
      const needle = query.q.trim().toLowerCase();
      const hay = `${payload.title} ${payload.externalItemId} ${payload.sku || ""}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }

    const override = ctx.overrideByCanonicalKey.get(identity.canonicalKey) ?? null;

    // 1. Resolve vínculo com Produto Interno (`pricing_code_links` confirmado -> `erp_listing_links` existente)
    const extSystem: ExternalCodeSystem =
      payload.platform === "mercadolivre" ? "mercadolivre_sku" : "shopee_sku";
    const cleanSkuUpper = payload.sku ? payload.sku.trim().toUpperCase() : "";

    const codeLinkProdId = cleanSkuUpper
      ? ctx.confirmedCodeLinkByKey.get(`${extSystem}:${payload.sellerId}:${cleanSkuUpper}`) ??
        ctx.confirmedCodeLinkByKey.get(`${extSystem}::${cleanSkuUpper}`) ??
        null
      : null;

    const erpLinkEntry =
      ctx.erpLinkByPlatformItem.get(
        `${payload.platform}:${payload.externalItemId.toUpperCase()}`
      ) ?? null;

    const internalProductId = codeLinkProdId ?? erpLinkEntry?.productId ?? null;
    const internalProduct = internalProductId
      ? ctx.erpById.get(internalProductId) ?? null
      : null;
    const prodCostRow = internalProductId
      ? ctx.productCostByProdId.get(internalProductId) ?? null
      : null;

    // 2. Resolve Perfil selecionado (Override do Anúncio -> Perfil Padrão do Produto Interno -> null = Pendência!)
    const resolvedProfileId =
      (override?.profile_id ? String(override.profile_id) : null) ??
      (prodCostRow?.default_profile_id ? String(prodCostRow.default_profile_id) : null);

    if (query.profileId && resolvedProfileId !== query.profileId) {
      continue;
    }

    const profileWrapper = resolvedProfileId
      ? ctx.profileById.get(resolvedProfileId) ?? null
      : null;
    const activeProfileDef = profileWrapper?.publishedDefinition ?? null;
    const customFormulaDef =
      activeProfileDef?.formulaVersionId
        ? ctx.formulaDefByVersionRowId.get(activeProfileDef.formulaVersionId) ?? null
        : null;

    // 3. Regra de negócio: sempre calcula e exibe a margem pelo preço real de venda
    // (preço da campanha quando houver promoção ativa; preço cheio quando não houver campanha).
    const priceSel = resolveListingPriceForSimulation({
      basePriceRs: payload.basePriceRs,
      promoPriceRs: payload.promoPriceRs,
      preferMode: "active_promo",
    });
    const activePriceStr = priceSel.promoPriceRs ?? priceSel.baseFullPriceRs;

    // 4. Resolve Taxas e Frete com origem rotulada
    let marketplaceInputs: MarketplaceFeeInputs;
    let shopeeHistRef: (ShopeeOrdersHistoricalReference & { label: string }) | null = null;

    if (payload.platform === "mercadolivre") {
      const mlListingType = payload.listingTypeRaw === "premium" ? "premium" : "classic";
      const mlFees = deriveMlFixedFeeFromSyncedListing({
        activePriceRs: activePriceStr,
        saleFeeAmountRs: payload.saleFeeAmountRs,
        saleFeePctPoints: payload.saleFeePctPoints,
        lastSyncedAt: payload.lastSyncedAt,
      });

      const cachedQuoteMap =
        override?.cached_ml_quote && typeof override.cached_ml_quote === "object"
          ? (override.cached_ml_quote as Record<string, any>)
          : null;
      const cachedV2 = cachedQuoteMap?.[`v2|${priceSel.selectedPriceRs}|${mlListingType}`];
      const useCachedLiveQuote =
        Boolean(cachedV2) &&
        (Decimal.from(payload.shippingCostRs).isZero() ||
          priceSel.selectedPriceRs !== activePriceStr);

      const resolvedCommPct = useCachedLiveQuote
        ? Decimal.from(cachedV2.commissionPctPoints ?? mlFees.commissionPctPoints.value).toFixed(2)
        : mlFees.commissionPctPoints.value;
      const resolvedFixedFee = useCachedLiveQuote
        ? Decimal.from(cachedV2.fixedFeeRs ?? mlFees.fixedFeeRs.value).toFixed(2)
        : mlFees.fixedFeeRs.value;
      const resolvedCommAmountRs = useCachedLiveQuote && cachedV2.commissionAmountRs !== undefined
        ? Decimal.from(cachedV2.commissionAmountRs).toFixed(2)
        : priceSel.selectedPriceRs === activePriceStr &&
          Decimal.from(payload.saleFeeAmountRs).gt(Decimal.ZERO)
        ? Decimal.max(
            Decimal.ZERO,
            Decimal.from(payload.saleFeeAmountRs).sub(Decimal.from(resolvedFixedFee))
          ).toFixed(2)
        : Decimal.from(priceSel.selectedPriceRs)
            .mul(Decimal.fromPctPoints(resolvedCommPct))
            .round(2)
            .toFixed(2);
      const resolvedShippingRs = useCachedLiveQuote
        ? Decimal.from(cachedV2.sellerShippingRs ?? payload.shippingCostRs).toFixed(2)
        : payload.shippingCostRs;

      marketplaceInputs = {
        commissionPctPoints: resolvedCommPct,
        commissionAmountRs: resolvedCommAmountRs,
        commissionOrigin: useCachedLiveQuote
          ? "ml_live_quote_readonly"
          : mlFees.commissionPctPoints.origin,
        commissionUpdatedAt: useCachedLiveQuote
          ? String(cachedV2.quotedAt || mlFees.commissionPctPoints.updatedAt || "")
          : mlFees.commissionPctPoints.updatedAt,
        fixedFeeRs: resolvedFixedFee,
        fixedFeeOrigin: useCachedLiveQuote
          ? "ml_live_quote_readonly"
          : mlFees.fixedFeeRs.origin,
        sellerShippingRs: resolvedShippingRs,
        shippingOrigin: useCachedLiveQuote ? "ml_live_quote_readonly" : "api_ml",
        marketplaceRebateRs:
          override?.manual_rebate_rs !== null && override?.manual_rebate_rs !== undefined
            ? Decimal.from(override.manual_rebate_rs).toFixed(2)
            : "0.00",
        rebateOrigin: "manual",
        listingType: mlListingType,
        weightGrams: internalProduct?.computed_total_weight_grams ?? null,
        freeShipping: payload.freeShipping,
        lastSyncedAt: payload.lastSyncedAt,
      };
    } else {
      const storeRule =
        ctx.feeRuleByKey.get(`shopee:${payload.sellerId}`) ??
        ctx.feeRuleByKey.get("shopee:") ??
        createDefaultSeedMarketplaceFeeRules().shopee;

      const histAgg = shopeeHistAgg.get(`${payload.sellerId}:${payload.externalItemId}`);
      const histObj: ShopeeOrdersHistoricalReference | null =
        histAgg && histAgg.count > 0
          ? {
              ordersCount: histAgg.count,
              avgCommissionPctPoints: histAgg.sumPct.div(histAgg.count).toFixed(2),
              avgShippingRs: histAgg.sumShip.div(histAgg.count).toFixed(2),
              lastOrderDate: histAgg.lastDate,
            }
          : null;

      const shpFees = resolveShopeeListingFeesFromRule({
        activePriceRs: priceSel.selectedPriceRs,
        storeRuleSet: storeRule,
        historicalOrdersRef: histObj,
      });
      shopeeHistRef = shpFees.historicalReference;
      const shpCommAmountRs = Decimal.from(priceSel.selectedPriceRs)
        .mul(Decimal.fromPctPoints(shpFees.commissionPctPoints.value))
        .round(2)
        .toFixed(2);

      marketplaceInputs = {
        commissionPctPoints: shpFees.commissionPctPoints.value,
        commissionAmountRs: shpCommAmountRs,
        commissionOrigin: shpFees.commissionPctPoints.origin,
        commissionUpdatedAt: shpFees.commissionPctPoints.updatedAt,
        fixedFeeRs: shpFees.fixedFeeRs.value,
        fixedFeeOrigin: shpFees.fixedFeeRs.origin,
        sellerShippingRs: shpFees.sellerShippingRs.value,
        shippingOrigin: shpFees.sellerShippingRs.origin,
        marketplaceRebateRs:
          override?.manual_rebate_rs !== null && override?.manual_rebate_rs !== undefined
            ? Decimal.from(override.manual_rebate_rs).toFixed(2)
            : "0.00",
        rebateOrigin: "manual",
        listingType: "any",
        weightGrams: internalProduct?.computed_total_weight_grams ?? null,
        freeShipping: payload.freeShipping,
        lastSyncedAt: payload.lastSyncedAt,
      };
    }

    // 5. Resolve Custo e IPI com as 5 camadas de precedência
    const erpSnapshot = internalProductId
      ? buildErpSnapshotForResolver(
          internalProductId,
          ctx.erpById,
          ctx.productCostByProdId
        )
      : null;

    const fiscalRecord: PricingProductCostRecordInput | null = prodCostRow
      ? {
          costAmount: prodCostRow.cost_amount,
          costSource: prodCostRow.cost_source,
          costUpdatedAt: prodCostRow.cost_updated_at,
          ipiPctPoints: prodCostRow.ipi_pct_points,
          ipiSource: prodCostRow.ipi_source,
          ipiUpdatedAt: prodCostRow.ipi_updated_at,
          pendingProtheusCost: prodCostRow.pending_protheus_cost,
          pendingProtheusIpiPctPoints: prodCostRow.pending_protheus_ipi_pct_points,
          pendingProtheusSyncedAt: prodCostRow.pending_protheus_synced_at,
        }
      : null;

    const skuCost = resolveSkuCostAndIpi({
      ipiType: activeProfileDef?.ipiType ?? "entrada",
      quantityPerSale: erpLinkEntry?.quantityPerSale ?? "1",
      pricingProductCost: fiscalRecord,
      erpProduct: erpSnapshot,
      listingLevelManual: override
        ? {
            costRs: override.manual_cost_rs,
            ipiPctPoints: override.manual_ipi_pct_points,
            updatedAt: override.updated_at ? String(override.updated_at) : null,
          }
        : null,
    });

    if (identity.variationPendingSync) {
      skuCost.extraWarnings = [
        ...(skuCost.extraWarnings ?? []),
        {
          code: "VARIATION_PENDING_SYNC",
          severity: "warning",
          message:
            "Este anúncio da Shopee possui apenas o item pai sincronizado; variações individuais estão marcadas como pendência.",
        },
      ];
    }

    // 6. Executa cálculo puro Preço -> Margem
    const calc = calculatePriceToMargin({
      profile: activeProfileDef,
      customFormula: customFormulaDef,
      priceRs: priceSel.selectedPriceRs,
      priceMode: priceSel.modeUsed,
      baseFullPriceRs: priceSel.baseFullPriceRs,
      skuCost,
      marketplace: marketplaceInputs,
      staleThresholdHours: settings.stale_sync_threshold_hours,
    });

    const semaphore = classifySemaphore(calc, settings);
    const targetMarginAlert = evaluateListingTargetMarginAlert({
      targetMarginPctPoints: override?.target_margin_pct_points ?? null,
      targetMarginHighDeltaPct: override?.target_margin_high_delta_pct ?? 5,
      calc,
    });

    if (query.onlyPending && semaphore !== "pending" && !identity.variationPendingSync) {
      continue;
    }
    if (query.semaphore && query.semaphore !== "all" && semaphore !== query.semaphore) {
      continue;
    }
    if (query.marginAlert && query.marginAlert !== "all") {
      if (
        query.marginAlert === "below_target" &&
        targetMarginAlert.status !== "below_target"
      ) {
        continue;
      }
      if (
        query.marginAlert === "above_target" &&
        targetMarginAlert.status !== "above_target"
      ) {
        continue;
      }
      if (
        query.marginAlert === "any_alert" &&
        targetMarginAlert.status !== "below_target" &&
        targetMarginAlert.status !== "above_target"
      ) {
        continue;
      }
    }

    enrichedRows.push({
      canonicalListingKey: identity.canonicalKey,
      visualGroupKey: identity.visualGroupKey,
      platform: payload.platform,
      sellerId: payload.sellerId,
      storeName: payload.storeName,
      externalItemId: payload.externalItemId,
      externalVariationId: payload.externalVariationId,
      variationName: payload.variationName,
      variationPendingSync: identity.variationPendingSync,
      sku: payload.sku,
      title: payload.title,
      thumbnailUrl: payload.thumbnailUrl,
      permalink: payload.permalink,
      listingTypeLabel: payload.listingTypeLabel,
      status: payload.status,
      lastSyncedAt: payload.lastSyncedAt,
      baseFullPriceRs: priceSel.baseFullPriceRs,
      promoPriceRs: priceSel.promoPriceRs,
      activePriceRs: activePriceStr,
      selectedPriceRs: priceSel.selectedPriceRs,
      selectedPriceMode: priceSel.modeUsed,
      hasActivePromotion: priceSel.hasActivePromotion,
      promoBadgeLabel: priceSel.promoBadgeLabel,
      internalProductId,
      internalProductSku: internalProduct?.sku ?? null,
      internalProductName: internalProduct?.name ?? null,
      selectedProfileId: activeProfileDef?.id ?? null,
      selectedProfileName: activeProfileDef?.name ?? null,
      selectedProfileVersion: activeProfileDef?.versionNumber ?? null,
      marketplaceInputs,
      shopeeHistoricalReference: shopeeHistRef,
      costRs: skuCost.costRs !== null && skuCost.costRs !== undefined ? String(skuCost.costRs) : null,
      costOrigin: skuCost.costOrigin ?? null,
      costUpdatedAt: skuCost.costUpdatedAt ?? null,
      ipiPctPoints:
        skuCost.ipiPctPoints !== null && skuCost.ipiPctPoints !== undefined
          ? String(skuCost.ipiPctPoints)
          : null,
      ipiOrigin: skuCost.ipiOrigin ?? null,
      ipiUpdatedAt: skuCost.ipiUpdatedAt ?? null,
      hasProtheusDivergence: Boolean(skuCost.hasProtheusDivergence),
      targetMarginAlert,
      semaphore,
      calculation: calc,
    });
  }

  // Resumo global dos itens filtrados antes da paginação
  const summary = {
    total: enrichedRows.length,
    green: enrichedRows.filter((r) => r.semaphore === "green").length,
    yellow: enrichedRows.filter((r) => r.semaphore === "yellow").length,
    red: enrichedRows.filter((r) => r.semaphore === "red").length,
    loss: enrichedRows.filter((r) => r.semaphore === "loss").length,
    pending: enrichedRows.filter((r) => r.semaphore === "pending").length,
    variationPendingCount: enrichedRows.filter((r) => r.variationPendingSync).length,
    belowTargetCount: enrichedRows.filter(
      (r) => r.targetMarginAlert.status === "below_target"
    ).length,
    aboveTargetCount: enrichedRows.filter(
      (r) => r.targetMarginAlert.status === "above_target"
    ).length,
  };

  // Paginação server-side determinística
  const pageSize = Math.max(1, Math.min(200, Number(query.pageSize || 50)));
  const totalPages = Math.max(1, Math.ceil(enrichedRows.length / pageSize));
  const page = Math.max(1, Math.min(totalPages, Number(query.page || 1)));
  const startIdx = (page - 1) * pageSize;
  const paginatedItems = enrichedRows.slice(startIdx, startIdx + pageSize);

  return {
    items: paginatedItems,
    pagination: {
      page,
      pageSize,
      totalItems: enrichedRows.length,
      totalPages,
    },
    summary,
    accounts: ctx.accounts,
  };
}

// ============================================================================
// 5.1 META DE MARGEM POR ANÚNCIO (ALERTA BAIXO & MUITO ALTO)
// ============================================================================

export async function saveListingTargetMargin(params: {
  db: PricingDbClient;
  tenant: PricingTenantAuthContext;
  canonicalListingKey: string;
  platform: "mercadolivre" | "shopee";
  sellerId: string;
  externalItemId: string;
  externalVariationId?: string;
  targetMarginPctPoints: string | null;
  targetMarginHighDeltaPct: string;
}): Promise<{
  targetMarginPctPoints: string | null;
  targetMarginHighDeltaPct: string;
}> {
  const { db, tenant } = params;
  const nowIso = new Date().toISOString();

  const { error } = await db.from("pricing_listing_overrides").upsert(
    {
      organization_id: tenant.organizationId,
      canonical_listing_key: params.canonicalListingKey,
      platform: params.platform,
      seller_id: params.sellerId,
      external_item_id: params.externalItemId,
      external_variation_id: params.externalVariationId || "root",
      target_margin_pct_points: params.targetMarginPctPoints,
      target_margin_high_delta_pct: params.targetMarginHighDeltaPct,
      updated_by: tenant.userId,
      updated_at: nowIso,
    },
    { onConflict: "organization_id,canonical_listing_key" }
  );

  if (error) {
    const code = String((error as any)?.code || "");
    const msg = String((error as any)?.message || "");
    if (
      code === "42703" ||
      code === "PGRST204" ||
      msg.toLowerCase().includes("target_margin_pct_points")
    ) {
      throw new PricingApiError(
        503,
        "TARGET_MARGIN_MIGRATION_PENDING",
        "Colunas de Meta de Margem ainda não foram aplicadas no Supabase. Execute a migration 20261230160000_add_listing_target_margin_alerts.sql no SQL Editor."
      );
    }
    throw new PricingApiError(
      500,
      "SAVE_TARGET_MARGIN_FAILED",
      `Erro ao salvar meta de margem do anúncio: ${msg}`
    );
  }

  return {
    targetMarginPctPoints: params.targetMarginPctPoints,
    targetMarginHighDeltaPct: params.targetMarginHighDeltaPct,
  };
}

// ============================================================================
// 5. SIMULAÇÃO SOB DEMANDA E GRAVAÇÃO DE SNAPSHOT IMUTÁVEL
// ============================================================================

export async function runAndOptionallySaveSimulation(params: {
  db: PricingDbClient;
  tenant: PricingTenantAuthContext;
  settings: PricingOrgSettings;
  canonicalListingKey: string;
  platform: "mercadolivre" | "shopee";
  sellerId: string;
  externalItemId: string;
  externalVariationId?: string;
  internalProductId?: string | null;
  profileId: string;
  mode: "price_to_margin" | "margin_to_price";
  priceRs?: string;
  targetMarginPctPoints?: string;
  psychologicalRounding?: PsychologicalRoundingMode;
  currentListingPriceRs?: string | null;
  costRs: string;
  costOrigin?: MarketplaceFeeInputs["commissionOrigin"];
  ipiPctPoints: string;
  ipiOrigin?: MarketplaceFeeInputs["commissionOrigin"];
  marketplace: MarketplaceFeeInputs;
  useExactMarketplaceInputs?: boolean;
  saveSnapshot?: boolean;
  persistSelectedProfileOnListing?: boolean;
  notes?: string | null;
}): Promise<{
  mode: "price_to_margin" | "margin_to_price";
  result: ForwardCalculationResult | ReverseCalculationResult;
  savedSimulationId: string | null;
}> {
  const { db, tenant, settings } = params;
  const ctx = await loadOrganizationPricingContext(db, tenant.organizationId);

  const profileWrap = ctx.profileById.get(params.profileId);
  if (
    !profileWrap ||
    !profileWrap.publishedDefinition ||
    !profileWrap.publishedProfileVersionRowId ||
    !profileWrap.publishedFormulaVersionRowId
  ) {
    throw new PricingApiError(
      404,
      "PROFILE_NOT_FOUND",
      "Perfil de precificação não encontrado ou sem versão publicada nesta organização."
    );
  }

  if (params.internalProductId && !ctx.erpById.has(params.internalProductId)) {
    throw new PricingApiError(
      404,
      "PRODUCT_NOT_FOUND",
      "Produto interno informado não pertence a esta organização."
    );
  }

  const profileDef = profileWrap.publishedDefinition;
  const formulaDef =
    ctx.formulaDefByVersionRowId.get(profileWrap.publishedFormulaVersionRowId) ?? null;

  const feeRuleSet =
    ctx.feeRuleByKey.get(`${params.platform}:${params.sellerId}`) ??
    ctx.feeRuleByKey.get(`${params.platform}:`) ??
    null;

  const skuCost = {
    costRs: params.costRs,
    costOrigin: params.costOrigin ?? "simulation_override",
    ipiPctPoints: params.ipiPctPoints,
    ipiOrigin: params.ipiOrigin ?? "simulation_override",
  };

  let result: ForwardCalculationResult | ReverseCalculationResult;
  let forwardToPersist: Extract<ForwardCalculationResult, { status: "ok" }> | null = null;

  if (params.mode === "price_to_margin") {
    const fwd = calculatePriceToMargin({
      profile: profileDef,
      customFormula: formulaDef,
      priceRs: params.priceRs ?? "0",
      skuCost,
      marketplace: params.marketplace,
      staleThresholdHours: settings.stale_sync_threshold_hours,
    });
    result = fwd;
    if (fwd.status === "ok") {
      forwardToPersist = fwd;
    }
  } else {
    const shouldUseLocalFeeRuleSet =
      !params.useExactMarketplaceInputs &&
      params.marketplace.shippingOrigin !== "ml_live_quote_readonly" &&
      params.marketplace.shippingOrigin !== "manual" &&
      params.marketplace.shippingOrigin !== "simulation_override";

    const rev = calculateMarginToPrice({
      profile: profileDef,
      customFormula: formulaDef,
      targetMarginPctPoints: params.targetMarginPctPoints ?? "0",
      skuCost,
      marketplace: params.marketplace,
      currentListingPriceRs: params.currentListingPriceRs ?? null,
      feeRuleSet: shouldUseLocalFeeRuleSet ? feeRuleSet : null,
      psychologicalRounding:
        params.psychologicalRounding ?? settings.default_rounding_mode,
      staleThresholdHours: settings.stale_sync_threshold_hours,
    });
    result = rev;
    if (rev.status === "ok") {
      forwardToPersist = rev.realMarginAtSuggestedPrice;
    }
  }

  if (params.persistSelectedProfileOnListing) {
    await db.from("pricing_listing_overrides").upsert(
      {
        organization_id: tenant.organizationId,
        canonical_listing_key: params.canonicalListingKey,
        platform: params.platform,
        seller_id: params.sellerId,
        external_item_id: params.externalItemId,
        external_variation_id: params.externalVariationId || "root",
        profile_id: params.profileId,
        updated_by: tenant.userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id,canonical_listing_key" }
    );
  }

  let savedSimulationId: string | null = null;

  if (params.saveSnapshot) {
    if (!forwardToPersist) {
      throw new PricingApiError(
        400,
        "CANNOT_SAVE_INCOMPLETE_SIMULATION",
        "Não é possível salvar uma simulação pendente ou com margem matematicamente impossível."
      );
    }

    const immutableSnap = createImmutableSimulationSnapshot({
      canonicalListingKey: params.canonicalListingKey,
      profile: profileDef,
      customFormula: formulaDef,
      mode: params.mode,
      inputs: {
        priceRs: params.priceRs,
        targetMarginPctPoints: params.targetMarginPctPoints,
        psychologicalRounding:
          params.psychologicalRounding ?? settings.default_rounding_mode,
        skuCost,
        marketplace: params.marketplace,
      },
      forwardResult: forwardToPersist,
    });

    const { data: savedRow, error: sErr } = await db
      .from("pricing_simulations")
      .insert({
        organization_id: tenant.organizationId,
        canonical_listing_key: params.canonicalListingKey,
        platform: params.platform,
        seller_id: params.sellerId,
        external_item_id: params.externalItemId,
        external_variation_id: params.externalVariationId || "root",
        internal_product_id: params.internalProductId ?? null,
        profile_id: params.profileId,
        profile_version_id: profileWrap.publishedProfileVersionRowId,
        formula_version_id: profileWrap.publishedFormulaVersionRowId,
        simulation_mode: params.mode,
        simulated_price_rs: forwardToPersist.priceRs,
        target_margin_pct_points: params.targetMarginPctPoints ?? null,
        net_revenue_rs: forwardToPersist.netRevenueRs,
        margin_rs: forwardToPersist.marginRs,
        margin_pct_on_net_revenue: forwardToPersist.marginPctOnNetRevenue,
        is_loss: forwardToPersist.isLoss,
        inputs_snapshot: immutableSnap.inputs,
        sourced_values_snapshot: immutableSnap.sourcedSnapshot,
        profile_version_snapshot: immutableSnap.profileSnapshot,
        formula_version_snapshot: immutableSnap.formulaSnapshot ?? {
          builtinFamily: profileDef.family,
        },
        result_breakdown_snapshot: {
          netRevenueRs: forwardToPersist.netRevenueRs,
          marginRs: forwardToPersist.marginRs,
          marginPctOnNetRevenue: forwardToPersist.marginPctOnNetRevenue,
          marginPctOnPrice: forwardToPersist.marginPctOnPrice,
          breakdown: forwardToPersist.breakdown,
          warnings: forwardToPersist.warnings,
        },
        notes: params.notes ?? null,
        created_by: tenant.userId,
      })
      .select("id")
      .single();

    if (sErr || !savedRow) {
      throw new PricingApiError(
        500,
        "SAVE_SIMULATION_FAILED",
        sErr?.message || "Erro ao gravar snapshot da simulação."
      );
    }
    savedSimulationId = String(savedRow.id);
  }

  return {
    mode: params.mode,
    result,
    savedSimulationId,
  };
}

// ============================================================================
// 6. CUSTO/IPI DO PRODUTO OU ANÚNCIO & GESTÃO DE VÍNCULOS DE-PARA
// ============================================================================

export async function saveSkuOrListingManualCost(params: {
  db: PricingDbClient;
  tenant: PricingTenantAuthContext;
  target: "product" | "listing_override" | "resolve_protheus_divergence";
  productId?: string;
  canonicalListingKey?: string;
  platform?: "mercadolivre" | "shopee";
  sellerId?: string;
  externalItemId?: string;
  externalVariationId?: string;
  costRs?: string | null;
  ipiPctPoints?: string | null;
  defaultProfileId?: string | null;
  manualRebateRs?: string | null;
  preferredPriceMode?: "active_promo" | "base_full";
  divergenceResolution?: "keep_manual" | "accept_protheus";
}) {
  const { db, tenant } = params;
  const nowIso = new Date().toISOString();

  if (params.defaultProfileId) {
    const { data: prof } = await db
      .from("pricing_profiles")
      .select("id")
      .eq("organization_id", tenant.organizationId)
      .eq("id", params.defaultProfileId)
      .maybeSingle();
    if (!prof) {
      throw new PricingApiError(
        404,
        "PROFILE_NOT_FOUND",
        "Perfil informado não pertence a esta organização."
      );
    }
  }

  if (params.target === "listing_override") {
    if (
      !params.canonicalListingKey ||
      !params.platform ||
      !params.sellerId ||
      !params.externalItemId
    ) {
      throw new PricingApiError(
        400,
        "MISSING_LISTING_IDENTITY",
        "Identidade canônica do anúncio incompleta para salvar configurações locais."
      );
    }

    const payload: Record<string, unknown> = {
      organization_id: tenant.organizationId,
      canonical_listing_key: params.canonicalListingKey,
      platform: params.platform,
      seller_id: params.sellerId,
      external_item_id: params.externalItemId,
      external_variation_id: params.externalVariationId || "root",
      updated_by: tenant.userId,
      updated_at: nowIso,
    };

    if (params.costRs !== undefined) {
      payload.manual_cost_rs =
        params.costRs !== null ? Decimal.from(params.costRs).toFixed(4) : null;
    }
    if (params.ipiPctPoints !== undefined) {
      payload.manual_ipi_pct_points =
        params.ipiPctPoints !== null
          ? Decimal.from(params.ipiPctPoints).toFixed(4)
          : null;
    }
    if (params.defaultProfileId !== undefined) {
      payload.profile_id = params.defaultProfileId;
    }
    if (params.manualRebateRs !== undefined) {
      payload.manual_rebate_rs =
        params.manualRebateRs !== null
          ? Decimal.from(params.manualRebateRs).toFixed(4)
          : null;
    }
    if (params.preferredPriceMode !== undefined) {
      payload.preferred_price_mode = params.preferredPriceMode;
    }

    const { data, error } = await db
      .from("pricing_listing_overrides")
      .upsert(payload, { onConflict: "organization_id,canonical_listing_key" })
      .select("*")
      .single();

    if (error || !data) {
      throw new PricingApiError(
        500,
        "LISTING_OVERRIDE_FAILED",
        error?.message || "Falha ao salvar valores do anúncio."
      );
    }

    await recordPricingAuditLog(db, {
      tenant,
      actionType: "sku_cost_updated",
      entityType: "pricing_listing_overrides",
      entityId: params.canonicalListingKey,
      afterState: payload,
    });

    return data;
  }

  // `product` ou `resolve_protheus_divergence`
  if (!params.productId) {
    throw new PricingApiError(400, "MISSING_PRODUCT_ID", "Informe o ID do produto interno.");
  }

  const { data: erpProd } = await db
    .from("erp_products")
    .select("id, sku")
    .eq("organization_id", tenant.organizationId)
    .eq("id", params.productId)
    .maybeSingle();

  if (!erpProd) {
    throw new PricingApiError(
      404,
      "PRODUCT_NOT_FOUND",
      "Produto interno não encontrado nesta organização."
    );
  }

  const { data: existingCost } = await db
    .from("pricing_product_costs")
    .select("*")
    .eq("organization_id", tenant.organizationId)
    .eq("product_id", params.productId)
    .maybeSingle();

  if (params.target === "resolve_protheus_divergence") {
    if (!existingCost || !existingCost.has_protheus_divergence) {
      throw new PricingApiError(
        400,
        "NO_DIVERGENCE_PENDING",
        "Não há divergência do Protheus pendente para este produto."
      );
    }

    const acceptProtheus = params.divergenceResolution === "accept_protheus";
    const patch: Record<string, unknown> = {
      pending_protheus_cost: null,
      pending_protheus_ipi_pct_points: null,
      pending_protheus_synced_at: null,
      has_protheus_divergence: false,
      updated_by: tenant.userId,
      updated_at: nowIso,
    };

    if (acceptProtheus) {
      if (existingCost.pending_protheus_cost !== null) {
        patch.cost_amount = existingCost.pending_protheus_cost;
        patch.cost_source = "protheus";
        patch.cost_updated_at = existingCost.pending_protheus_synced_at ?? nowIso;
      }
      if (existingCost.pending_protheus_ipi_pct_points !== null) {
        patch.ipi_pct_points = existingCost.pending_protheus_ipi_pct_points;
        patch.ipi_source = "protheus";
        patch.ipi_updated_at = existingCost.pending_protheus_synced_at ?? nowIso;
      }
    }

    const { data: resolved, error: rErr } = await db
      .from("pricing_product_costs")
      .update(patch)
      .eq("organization_id", tenant.organizationId)
      .eq("id", existingCost.id)
      .select("*")
      .single();

    if (rErr || !resolved) {
      throw new PricingApiError(
        500,
        "RESOLVE_DIVERGENCE_FAILED",
        rErr?.message || "Erro ao resolver divergência."
      );
    }

    await recordPricingAuditLog(db, {
      tenant,
      actionType: "protheus_divergence_resolved",
      entityType: "pricing_product_costs",
      entityId: params.productId,
      beforeState: existingCost,
      afterState: { resolution: params.divergenceResolution, ...patch },
    });

    return resolved;
  }

  // Salvar custo/IPI manual no cadastro do produto
  const upsertPayload: Record<string, unknown> = {
    organization_id: tenant.organizationId,
    product_id: params.productId,
    updated_by: tenant.userId,
    updated_at: nowIso,
  };

  if (params.costRs !== undefined && params.costRs !== null) {
    upsertPayload.cost_amount = Decimal.from(params.costRs).toFixed(4);
    upsertPayload.cost_source = "manual";
    upsertPayload.cost_updated_at = nowIso;
  }
  if (params.ipiPctPoints !== undefined && params.ipiPctPoints !== null) {
    upsertPayload.ipi_pct_points = Decimal.from(params.ipiPctPoints).toFixed(4);
    upsertPayload.ipi_source = "manual";
    upsertPayload.ipi_updated_at = nowIso;
  }
  if (params.defaultProfileId !== undefined) {
    upsertPayload.default_profile_id = params.defaultProfileId;
  }

  const { data: savedProdCost, error: scErr } = await db
    .from("pricing_product_costs")
    .upsert(upsertPayload, { onConflict: "organization_id,product_id" })
    .select("*")
    .single();

  if (scErr || !savedProdCost) {
    throw new PricingApiError(
      500,
      "SAVE_PRODUCT_COST_FAILED",
      scErr?.message || "Erro ao salvar custo/IPI no cadastro do produto."
    );
  }

  await recordPricingAuditLog(db, {
    tenant,
    actionType: "sku_cost_updated",
    entityType: "pricing_product_costs",
    entityId: params.productId,
    beforeState: existingCost ?? null,
    afterState: upsertPayload,
  });

  return savedProdCost;
}

export async function getCodeLinksWorkspace(params: {
  db: PricingDbClient;
  organizationId: string;
  settings: PricingOrgSettings;
}) {
  const { db, organizationId, settings } = params;

  const [listingsView, { data: allLinks }, { data: products }] = await Promise.all([
    listOrganizationPricingListings({
      db,
      organizationId,
      settings,
      query: { page: 1, pageSize: 200 },
    }),
    db
      .from("pricing_code_links")
      .select("*")
      .eq("organization_id", organizationId)
      .order("updated_at", { ascending: false }),
    db
      .from("erp_products")
      .select("id, code, sku, ean, name")
      .eq("organization_id", organizationId)
      .neq("status", "inactive")
      .order("name", { ascending: true }),
  ]);

  const typedProducts: InternalProductForMatching[] = (products ?? []).map((p: any) => ({
    id: String(p.id),
    code: String(p.code),
    sku: String(p.sku),
    ean: p.ean ? String(p.ean) : null,
    name: String(p.name),
  }));
  const prodById = new Map(typedProducts.map((p) => [p.id, p]));

  const confirmedKeys = new Set<string>();
  const linkedProdIds = new Set<string>();
  for (const l of allLinks ?? []) {
    if (l.link_status === "confirmed") {
      confirmedKeys.add(
        `${l.external_system}:${l.seller_id || ""}:${String(l.external_code)
          .trim()
          .toUpperCase()}`
      );
      linkedProdIds.add(String(l.internal_product_id));
    }
  }

  const unlinkedListings = listingsView.items.filter((i) => !i.internalProductId);
  const unlinkedCandidates: UnlinkedMarketplaceCandidate[] = unlinkedListings.map((i) => ({
    canonicalListingKey: i.canonicalListingKey,
    platform: i.platform,
    sellerId: i.sellerId,
    externalSku: i.sku,
    title: i.title,
  }));

  // Sugestões NUNCA confirmadas automaticamente (`linkStatus: "suggested"`)
  const computedSuggestions = computeCodeLinkSuggestions({
    products: typedProducts,
    unlinkedCandidates,
    alreadyConfirmedKeys: confirmedKeys,
  });

  const unlinkedProducts = typedProducts.filter((p) => !linkedProdIds.has(p.id));

  return {
    links: (allLinks ?? []).map((l: any) => {
      const p = prodById.get(String(l.internal_product_id));
      return {
        ...l,
        internal_product_sku: p?.sku ?? null,
        internal_product_name: p?.name ?? null,
      };
    }),
    pendingListings: unlinkedListings.map((i) => ({
      canonicalListingKey: i.canonicalListingKey,
      platform: i.platform,
      sellerId: i.sellerId,
      storeName: i.storeName,
      externalItemId: i.externalItemId,
      sku: i.sku,
      title: i.title,
    })),
    unlinkedProducts,
    suggestions: computedSuggestions,
  };
}

export async function confirmOrRejectCodeLink(params: {
  db: PricingDbClient;
  tenant: PricingTenantAuthContext;
  action: "confirm" | "reject";
  internalProductId: string;
  externalSystem: ExternalCodeSystem;
  sellerId?: string;
  externalCode: string;
  canonicalListingKey?: string | null;
  matchReason?: string;
  notes?: string | null;
}) {
  const { db, tenant } = params;
  const cleanCode = params.externalCode.trim();
  const cleanSeller = params.externalSystem === "protheus" ? "" : (params.sellerId || "").trim();

  const { data: prod } = await db
    .from("erp_products")
    .select("id, sku")
    .eq("organization_id", tenant.organizationId)
    .eq("id", params.internalProductId)
    .maybeSingle();

  if (!prod) {
    throw new PricingApiError(
      404,
      "PRODUCT_NOT_FOUND",
      "Produto interno não encontrado nesta organização."
    );
  }

  if (params.action === "confirm") {
    const { data: existingConfirmed } = await db
      .from("pricing_code_links")
      .select("id, internal_product_id, external_code")
      .eq("organization_id", tenant.organizationId)
      .eq("external_system", params.externalSystem)
      .eq("seller_id", cleanSeller)
      .eq("link_status", "confirmed");

    const conflicting = (existingConfirmed ?? []).find(
      (r: any) =>
        String(r.external_code).trim().toUpperCase() === cleanCode.toUpperCase() &&
        String(r.internal_product_id) !== params.internalProductId
    );

    if (conflicting) {
      throw new PricingApiError(
        409,
        "CODE_LINK_CONFLICT",
        `Conflito: o código "${cleanCode}" (${params.externalSystem}) já está confirmado para outro produto interno nesta organização.`
      );
    }
  }

  const nowIso = new Date().toISOString();
  const status = params.action === "confirm" ? "confirmed" : "rejected";

  const { data: existingPair } = await db
    .from("pricing_code_links")
    .select("id")
    .eq("organization_id", tenant.organizationId)
    .eq("internal_product_id", params.internalProductId)
    .eq("external_system", params.externalSystem)
    .eq("seller_id", cleanSeller);

  const matchedRow = (existingPair ?? []).find(
    (r: any) => true && r.id
  );
  void matchedRow;

  const { data: allPairRows } = await db
    .from("pricing_code_links")
    .select("id, external_code")
    .eq("organization_id", tenant.organizationId)
    .eq("internal_product_id", params.internalProductId)
    .eq("external_system", params.externalSystem)
    .eq("seller_id", cleanSeller);

  const exactPair = (allPairRows ?? []).find(
    (r: any) => String(r.external_code).trim().toUpperCase() === cleanCode.toUpperCase()
  );

  let savedRow: any;
  if (exactPair) {
    const { data, error } = await db
      .from("pricing_code_links")
      .update({
        link_status: status,
        canonical_listing_key: params.canonicalListingKey ?? null,
        confirmed_by: status === "confirmed" ? tenant.userId : null,
        confirmed_at: status === "confirmed" ? nowIso : null,
        notes: params.notes ?? null,
        updated_at: nowIso,
      })
      .eq("organization_id", tenant.organizationId)
      .eq("id", exactPair.id)
      .select("*")
      .single();

    if (error || !data) {
      throw new PricingApiError(500, "UPDATE_LINK_FAILED", error?.message || "Erro ao atualizar vínculo.");
    }
    savedRow = data;
  } else {
    const { data, error } = await db
      .from("pricing_code_links")
      .insert({
        organization_id: tenant.organizationId,
        internal_product_id: params.internalProductId,
        external_system: params.externalSystem,
        seller_id: cleanSeller,
        external_code: cleanCode,
        canonical_listing_key: params.canonicalListingKey ?? null,
        link_status: status,
        match_reason: params.matchReason ?? "manual",
        confidence_score: 100,
        confirmed_by: status === "confirmed" ? tenant.userId : null,
        confirmed_at: status === "confirmed" ? nowIso : null,
        notes: params.notes ?? null,
      })
      .select("*")
      .single();

    if (error || !data) {
      throw new PricingApiError(500, "CREATE_LINK_FAILED", error?.message || "Erro ao criar vínculo.");
    }
    savedRow = data;
  }

  await recordPricingAuditLog(db, {
    tenant,
    actionType: status === "confirmed" ? "code_link_confirmed" : "code_link_rejected",
    entityType: "pricing_code_links",
    entityId: String(savedRow.id),
    afterState: {
      internalProductId: params.internalProductId,
      externalSystem: params.externalSystem,
      sellerId: cleanSeller,
      externalCode: cleanCode,
      status,
    },
  });

  return savedRow;
}

export async function processCodeLinksSpreadsheetImport(params: {
  db: PricingDbClient;
  tenant: PricingTenantAuthContext;
  buffer: Buffer;
  fileName: string;
  mode: "preview" | "commit";
}) {
  const { db, tenant, buffer, fileName, mode } = params;

  const [{ data: products }, { data: confirmedLinks }] = await Promise.all([
    db
      .from("erp_products")
      .select("id, code, sku, ean, name")
      .eq("organization_id", tenant.organizationId)
      .neq("status", "inactive"),
    db
      .from("pricing_code_links")
      .select("internal_product_id, external_system, seller_id, external_code")
      .eq("organization_id", tenant.organizationId)
      .eq("link_status", "confirmed"),
  ]);

  const typedProds: InternalProductForMatching[] = (products ?? []).map((p: any) => ({
    id: String(p.id),
    code: String(p.code),
    sku: String(p.sku),
    ean: p.ean ? String(p.ean) : null,
    name: String(p.name),
  }));
  const prodById = new Map(typedProds.map((p) => [p.id, p]));

  const preview = previewCodeLinksSpreadsheet({
    buffer,
    fileName,
    products: typedProds,
    existingConfirmedLinks: (confirmedLinks ?? []).map((c: any) => ({
      internalProductId: String(c.internal_product_id),
      internalProductSku: prodById.get(String(c.internal_product_id))?.sku ?? "",
      externalSystem: c.external_system as ExternalCodeSystem,
      sellerId: String(c.seller_id || ""),
      externalCode: String(c.external_code),
    })),
  });

  if (mode === "preview") {
    return {
      mode: "preview" as const,
      committedCount: 0,
      preview,
    };
  }

  if (preview.conflictCount > 0) {
    throw new PricingApiError(
      409,
      "IMPORT_HAS_CONFLICTS",
      `A planilha contém ${preview.conflictCount} conflito(s) de código externo. Resolva os conflitos na pré-visualização antes de confirmar a importação.`
    );
  }

  const readyItems = preview.items.filter((i) => i.status === "ready");
  let committedCount = 0;

  for (const item of readyItems) {
    await confirmOrRejectCodeLink({
      db,
      tenant,
      action: "confirm",
      internalProductId: item.internalProductId,
      externalSystem: item.externalSystem,
      sellerId: item.sellerId,
      externalCode: item.externalCode,
      matchReason: "spreadsheet_import",
    });
    committedCount += 1;
  }

  await recordPricingAuditLog(db, {
    tenant,
    actionType: "code_links_bulk_imported",
    entityType: "pricing_code_links",
    entityId: fileName,
    afterState: {
      fileName,
      totalSpreadsheetRows: preview.totalSpreadsheetRows,
      committedCount,
      alreadyLinkedCount: preview.alreadyLinkedCount,
      invalidCount: preview.invalidCount,
    },
  });

  return {
    mode: "commit" as const,
    committedCount,
    preview,
  };
}
