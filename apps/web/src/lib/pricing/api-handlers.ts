import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { getAuthContext, type AuthContext } from "@/lib/auth/context";
import { getActiveMarketplaceToken } from "@/lib/services/marketplaceIntegrations";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  codeLinkActionBodySchema,
  listPricingListingsQuerySchema,
  manageFormulaActionSchema,
  manageProfileActionSchema,
  mlReadOnlyQuoteQuerySchema,
  previewFormulaBodySchema,
  runSimulationBodySchema,
  saveFormulaDraftBodySchema,
  saveListingTargetMarginBodySchema,
  saveProfileDraftBodySchema,
  saveSkuCostBodySchema,
  updatePricingFeatureFlagSchema,
  upsertFeeRuleBodySchema,
} from "@/lib/validators/pricing";
import { DecimalError } from "./decimal";
import {
  getPricingFeatureStatus,
  hasPricingPermission,
  PricingApiError,
  recordPricingAuditLog,
  requirePricingAccess,
  updatePricingOrgSettingsAndFlag,
  type PricingDbClient,
} from "./feature-flag";
import { FormulaAstError } from "./formula-ast";
import { quoteMlFeeAndShippingReadOnly } from "./ml-readonly-quote";
import {
  confirmOrRejectCodeLink,
  getCodeLinksWorkspace,
  listOrganizationFormulas,
  listOrganizationPricingListings,
  listOrganizationProfiles,
  previewFormulaCandidateSideBySide,
  processCodeLinksSpreadsheetImport,
  publishFormulaVersion,
  publishOrManageProfile,
  runAndOptionallySaveSimulation,
  saveFormulaDraftVersion,
  saveListingTargetMargin,
  saveProfileDraftVersion,
  saveSkuOrListingManualCost,
} from "./pricing-repository";

export interface PricingHandlerDeps {
  db?: PricingDbClient;
  auth?: AuthContext | null;
  resolveAuth?: () => Promise<AuthContext | null>;
  resolveMlToken?: (
    userId: string,
    organizationId: string,
    sellerId: string
  ) => Promise<string | null>;
  fetchFn?: typeof fetch;
  mlQuoteRateLimitMaxPerUser?: number;
  mlQuoteRateLimitMaxPerOrg?: number;
}

async function resolveDeps(deps?: PricingHandlerDeps): Promise<{
  db: PricingDbClient;
  auth: AuthContext | null;
}> {
  const db = deps?.db ?? (createSupabaseAdminClient() as unknown as PricingDbClient);
  const auth =
    deps && "auth" in deps
      ? deps.auth ?? null
      : deps?.resolveAuth
      ? await deps.resolveAuth()
      : await getAuthContext();
  return { db, auth };
}

export function handlePricingRouteError(err: unknown): NextResponse {
  if (err instanceof PricingApiError) {
    return NextResponse.json(
      { success: false, code: err.code, error: err.message },
      { status: err.status }
    );
  }

  if (err instanceof ZodError) {
    const firstIssue = err.issues[0];
    return NextResponse.json(
      {
        success: false,
        code: "VALIDATION_ERROR",
        error: firstIssue?.message || "Dados de entrada inválidos.",
        issues: err.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 }
    );
  }

  if (err instanceof DecimalError || err instanceof FormulaAstError) {
    return NextResponse.json(
      { success: false, code: err.code, error: err.message },
      { status: 400 }
    );
  }

  const msg = err instanceof Error ? err.message : "Erro interno inesperado no módulo de precificação.";
  return NextResponse.json(
    { success: false, code: "INTERNAL_ERROR", error: msg },
    { status: 500 }
  );
}

// ============================================================================
// 1. /api/pricing/feature-status (GET / PATCH)
// ============================================================================

export async function handleGetFeatureStatus(
  _req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant, featureStatus } = await requirePricingAccess({
      db,
      auth,
      action: "read",
      allowWhenModuleDisabled: true,
    });

    return NextResponse.json({
      success: true,
      schemaReady: featureStatus.schemaReady,
      enabled: featureStatus.enabled,
      forcedDisabledByEnv: featureStatus.forcedDisabledByEnv,
      permissions: {
        canRead: hasPricingPermission(tenant, "read"),
        canSimulate: hasPricingPermission(tenant, "simulate"),
        canSaveSimulation: hasPricingPermission(tenant, "save_simulation"),
        canDraft: hasPricingPermission(tenant, "draft"),
        canPublish: hasPricingPermission(tenant, "publish"),
        canToggleFlag: hasPricingPermission(tenant, "toggle_flag"),
      },
      settings: featureStatus.settings,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePatchFeatureStatus(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const rawBody = await req.json().catch(() => ({}));
    const parsed = updatePricingFeatureFlagSchema.parse(rawBody);

    const updated = await updatePricingOrgSettingsAndFlag({
      db,
      auth,
      updates: parsed,
    });

    return NextResponse.json({
      success: true,
      message: updated.enabled
        ? "Módulo de precificação ativado para esta organização."
        : "Configurações do módulo de precificação atualizadas.",
      ...updated,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

// ============================================================================
// 2. /api/pricing/listings (GET / POST) & /api/pricing/simulations (GET)
// ============================================================================

export async function handleGetPricingListings(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant, featureStatus } = await requirePricingAccess({
      db,
      auth,
      action: "read",
    });

    const sp = req.nextUrl.searchParams;
    const query = listPricingListingsQuerySchema.parse({
      page: sp.get("page") ?? undefined,
      pageSize: sp.get("pageSize") ?? undefined,
      store: sp.get("store") ?? undefined,
      platform: sp.get("platform") ?? undefined,
      q: sp.get("q") ?? undefined,
      sku: sp.get("sku") ?? undefined,
      semaphore: sp.get("semaphore") ?? undefined,
      marginAlert: sp.get("marginAlert") ?? undefined,
      onlyPending: sp.get("onlyPending") ?? undefined,
      profileId: sp.get("profileId") || undefined,
    });

    const data = await listOrganizationPricingListings({
      db,
      organizationId: tenant.organizationId,
      settings: featureStatus.settings,
      query,
    });

    return NextResponse.json({
      success: true,
      ...data,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePostPricingSimulation(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const rawBody = await req.json().catch(() => ({}));
    const parsed = runSimulationBodySchema.parse(rawBody);

    // Simulação efêmera (sem salvar) é liberada a `read_only` (`simulate`);
    // gravar snapshot ou fixar perfil no anúncio exige `save_simulation` (`finance+`).
    const requiredAction =
      parsed.saveSnapshot || parsed.persistSelectedProfileOnListing
        ? "save_simulation"
        : "simulate";

    const { tenant, featureStatus } = await requirePricingAccess({
      db,
      auth,
      action: requiredAction,
    });

    const simResult = await runAndOptionallySaveSimulation({
      db,
      tenant,
      settings: featureStatus.settings,
      ...parsed,
    });

    return NextResponse.json({
      success: true,
      ...simResult,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePostListingTargetMargin(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({
      db,
      auth,
      action: "save_simulation",
    });

    const rawBody = await req.json().catch(() => ({}));
    const parsed = saveListingTargetMarginBodySchema.parse(rawBody);

    const saved = await saveListingTargetMargin({
      db,
      tenant,
      canonicalListingKey: parsed.canonicalListingKey,
      platform: parsed.platform,
      sellerId: parsed.sellerId,
      externalItemId: parsed.externalItemId,
      externalVariationId: parsed.externalVariationId,
      targetMarginPctPoints: parsed.targetMarginPctPoints ?? null,
      targetMarginHighDeltaPct: parsed.targetMarginHighDeltaPct,
    });

    return NextResponse.json({
      success: true,
      ...saved,
      message:
        saved.targetMarginPctPoints !== null
          ? `Meta de margem (${saved.targetMarginPctPoints.replace(".", ",")}%) salva para este anúncio!`
          : "Meta de margem removida deste anúncio.",
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handleGetSavedSimulations(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({
      db,
      auth,
      action: "read",
    });

    const canonicalKey = req.nextUrl.searchParams.get("canonicalListingKey")?.trim() || "";
    const limit = Math.max(
      1,
      Math.min(100, parseInt(req.nextUrl.searchParams.get("limit") || "25", 10) || 25)
    );

    let q = db
      .from("pricing_simulations")
      .select("*")
      .eq("organization_id", tenant.organizationId)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (canonicalKey) {
      q = q.eq("canonical_listing_key", canonicalKey);
    }

    const { data, error } = await q;
    if (error) {
      throw new PricingApiError(
        500,
        "LIST_SIMULATIONS_FAILED",
        `Erro ao consultar histórico de simulações: ${error.message}`
      );
    }

    return NextResponse.json({
      success: true,
      simulations: data ?? [],
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

// ============================================================================
// 3. /api/pricing/profiles & /api/pricing/profiles/[id]
// ============================================================================

export async function handleGetProfiles(
  _req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "read" });
    const profiles = await listOrganizationProfiles(db, tenant.organizationId);
    return NextResponse.json({ success: true, profiles });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePostProfile(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const rawBody = await req.json().catch(() => ({}));
    const parsed = saveProfileDraftBodySchema.parse(rawBody);

    const { tenant } = await requirePricingAccess({
      db,
      auth,
      action: parsed.publishImmediately ? "publish" : "draft",
    });

    if (parsed.publishImmediately && !parsed.previewConfirmed) {
      throw new PricingApiError(
        400,
        "PREVIEW_CONFIRMATION_REQUIRED",
        "A publicação direta na criação do perfil exige pré-visualização comparativa confirmada (previewConfirmed: true), sem atalho em relação à publicação via PATCH."
      );
    }

    const draft = await saveProfileDraftVersion({
      db,
      tenant,
      duplicateFromProfileId: parsed.duplicateFromProfileId,
      slug: parsed.slug,
      name: parsed.name,
      description: parsed.description,
      family: parsed.family,
      costType: parsed.costType,
      ipiType: parsed.ipiType,
      formulaVersionId: parsed.formulaVersionId,
      parameters: parsed.parameters,
      validFrom: parsed.validFrom,
      validTo: parsed.validTo,
      changeNotes: parsed.changeNotes,
    });

    if (parsed.publishImmediately) {
      const published = await publishOrManageProfile({
        db,
        tenant,
        profileId: draft.profileId,
        action: "publish_draft",
        targetVersionId: draft.draftVersionId,
        previewConfirmed: parsed.previewConfirmed,
      });
      return NextResponse.json(
        {
          success: true,
          message: "Perfil validado no preview comparativo, criado e publicado com sucesso.",
          ...published,
        },
        { status: 201 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: "Rascunho de perfil criado com sucesso.",
        ...draft,
      },
      { status: 201 }
    );
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePutProfileDraft(
  req: NextRequest,
  profileId: string,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "draft" });
    const rawBody = await req.json().catch(() => ({}));
    const parsed = saveProfileDraftBodySchema.parse(rawBody);

    const draft = await saveProfileDraftVersion({
      db,
      tenant,
      profileId,
      name: parsed.name,
      description: parsed.description,
      family: parsed.family,
      costType: parsed.costType,
      ipiType: parsed.ipiType,
      formulaVersionId: parsed.formulaVersionId,
      parameters: parsed.parameters,
      validFrom: parsed.validFrom,
      validTo: parsed.validTo,
      changeNotes: parsed.changeNotes,
    });

    return NextResponse.json({
      success: true,
      message: "Nova versão em rascunho salva com sucesso (versão publicada anterior mantida intacta).",
      ...draft,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePatchProfileManage(
  req: NextRequest,
  profileId: string,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    // Publicar, reverter, ativar ou desativar perfil oficial => SOMENTE master_admin!
    const { tenant } = await requirePricingAccess({ db, auth, action: "publish" });
    const rawBody = await req.json().catch(() => ({}));
    const parsed = manageProfileActionSchema.parse(rawBody);

    const result = await publishOrManageProfile({
      db,
      tenant,
      profileId,
      action: parsed.action,
      targetVersionId: parsed.targetVersionId,
      previewConfirmed: parsed.previewConfirmed,
    });

    return NextResponse.json({
      success: true,
      message: "Operação no perfil concluída e auditada com sucesso.",
      ...result,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

// ============================================================================
// 4. /api/pricing/formulas, /formulas/[id] e /formulas/preview
// ============================================================================

export async function handleGetFormulas(
  _req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "read" });
    const formulas = await listOrganizationFormulas(db, tenant.organizationId);
    return NextResponse.json({ success: true, formulas });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePostFormulaPreview(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "draft" });
    const rawBody = await req.json().catch(() => ({}));
    const parsed = previewFormulaBodySchema.parse(rawBody);

    let prevFormula = null;
    if (parsed.previousFormulaVersionId) {
      const formulas = await listOrganizationFormulas(db, tenant.organizationId);
      for (const f of formulas) {
        if (
          f.publishedDefinition &&
          f.currentPublishedVersionId === parsed.previousFormulaVersionId
        ) {
          prevFormula = f.publishedDefinition;
          break;
        }
      }
    }

    const preview = previewFormulaCandidateSideBySide({
      candidateFormula: {
        steps: parsed.steps.map((s) => ({ ...s, id: s.id.toLowerCase() })),
        outputs: parsed.outputs,
        reversePriceExpression: parsed.reversePriceExpression ?? null,
      },
      previousFormula: prevFormula,
      customCases: parsed.customCases,
    });

    return NextResponse.json({
      success: true,
      ...preview,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePostFormulaDraft(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const rawBody = await req.json().catch(() => ({}));
    const parsed = saveFormulaDraftBodySchema.parse(rawBody);

    const { tenant } = await requirePricingAccess({
      db,
      auth,
      action: parsed.publishImmediately ? "publish" : "draft",
    });

    if (parsed.publishImmediately && !parsed.previewConfirmed) {
      throw new PricingApiError(
        400,
        "PREVIEW_CONFIRMATION_REQUIRED",
        "A publicação direta na criação da fórmula exige pré-visualização comparativa confirmada (previewConfirmed: true), sem atalho em relação à publicação via PATCH."
      );
    }

    const saved = await saveFormulaDraftVersion({
      db,
      tenant,
      slug: parsed.slug,
      name: parsed.name,
      description: parsed.description,
      familyHint: parsed.familyHint,
      steps: parsed.steps.map((s) => ({ ...s, id: s.id.toLowerCase() })),
      outputs: parsed.outputs,
      reversePriceExpression: parsed.reversePriceExpression ?? null,
      changeNotes: parsed.changeNotes,
    });

    if (parsed.publishImmediately) {
      const published = await publishFormulaVersion({
        db,
        tenant,
        formulaId: saved.formulaId,
        draftVersionId: saved.draftVersionId,
        previewConfirmed: parsed.previewConfirmed,
      });
      return NextResponse.json(
        {
          success: true,
          message: "Fórmula validada no preview comparativo, criada e publicada com sucesso.",
          ...published,
        },
        { status: 201 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: "Rascunho de fórmula salvo com sucesso.",
        ...saved,
      },
      { status: 201 }
    );
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePutFormulaDraft(
  req: NextRequest,
  formulaId: string,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "draft" });
    const rawBody = await req.json().catch(() => ({}));
    const parsed = saveFormulaDraftBodySchema.parse(rawBody);

    const saved = await saveFormulaDraftVersion({
      db,
      tenant,
      formulaId,
      name: parsed.name,
      description: parsed.description,
      steps: parsed.steps.map((s) => ({ ...s, id: s.id.toLowerCase() })),
      outputs: parsed.outputs,
      reversePriceExpression: parsed.reversePriceExpression ?? null,
      changeNotes: parsed.changeNotes,
    });

    return NextResponse.json({
      success: true,
      message: "Nova versão em rascunho da fórmula salva com sucesso.",
      ...saved,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePatchFormulaManage(
  req: NextRequest,
  formulaId: string,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "publish" });
    const rawBody = await req.json().catch(() => ({}));
    const parsed = manageFormulaActionSchema.parse(rawBody);

    if (parsed.action === "activate" || parsed.action === "deactivate") {
      const { data: header } = await db
        .from("pricing_formulas")
        .select("id, is_active")
        .eq("organization_id", tenant.organizationId)
        .eq("id", formulaId)
        .maybeSingle();

      if (!header) {
        throw new PricingApiError(
          404,
          "FORMULA_NOT_FOUND",
          "Fórmula não encontrada nesta organização."
        );
      }

      const nextActive = parsed.action === "activate";
      await db
        .from("pricing_formulas")
        .update({ is_active: nextActive })
        .eq("organization_id", tenant.organizationId)
        .eq("id", formulaId);

      await recordPricingAuditLog(db, {
        tenant,
        actionType: "formula_toggled",
        entityType: "pricing_formulas",
        entityId: formulaId,
        beforeState: { is_active: Boolean(header.is_active) },
        afterState: { is_active: nextActive },
      });

      return NextResponse.json({
        success: true,
        message: nextActive ? "Fórmula ativada." : "Fórmula desativada.",
      });
    }

    const published = await publishFormulaVersion({
      db,
      tenant,
      formulaId,
      draftVersionId: parsed.draftVersionId,
      previewConfirmed: parsed.previewConfirmed,
    });

    return NextResponse.json({
      success: true,
      message: "Nova versão da fórmula validada, publicada e auditada com sucesso.",
      ...published,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

// ============================================================================
// 5. /api/pricing/fee-rules, /sku-costs, /code-links, /code-links/import, /ml-quote
// ============================================================================

export async function handleGetFeeRules(
  _req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "read" });

    const { data, error } = await db
      .from("pricing_marketplace_fee_rules")
      .select("*")
      .eq("organization_id", tenant.organizationId)
      .order("platform", { ascending: true });

    if (error) {
      throw new PricingApiError(500, "DB_ERROR", `Erro ao listar regras de taxas: ${error.message}`);
    }

    return NextResponse.json({ success: true, rules: data ?? [] });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePutFeeRule(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "draft" });
    const rawBody = await req.json().catch(() => ({}));
    const parsed = upsertFeeRuleBodySchema.parse(rawBody);

    const payload = {
      organization_id: tenant.organizationId,
      platform: parsed.platform,
      seller_id: parsed.sellerId.trim(),
      name: parsed.name.trim(),
      tiers: parsed.tiers,
      is_active: true,
      updated_by: tenant.userId,
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await db
      .from("pricing_marketplace_fee_rules")
      .upsert(payload, { onConflict: "organization_id,platform,seller_id" })
      .select("*")
      .single();

    if (error || !data) {
      throw new PricingApiError(
        500,
        "SAVE_FEE_RULE_FAILED",
        error?.message || "Erro ao salvar tabela configurável de taxas."
      );
    }

    await recordPricingAuditLog(db, {
      tenant,
      actionType: "fee_rule_updated",
      entityType: "pricing_marketplace_fee_rules",
      entityId: String(data.id),
      afterState: payload,
    });

    return NextResponse.json({
      success: true,
      message: "Regra configurável de taxas salva com sucesso.",
      rule: data,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePostSkuCosts(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "draft" });
    const rawBody = await req.json().catch(() => ({}));
    const parsed = saveSkuCostBodySchema.parse(rawBody);

    const saved = await saveSkuOrListingManualCost({
      db,
      tenant,
      ...parsed,
    });

    return NextResponse.json({
      success: true,
      message: "Custo/IPI atualizado com sucesso.",
      record: saved,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handleGetCodeLinks(
  _req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant, featureStatus } = await requirePricingAccess({
      db,
      auth,
      action: "read",
    });

    const workspace = await getCodeLinksWorkspace({
      db,
      organizationId: tenant.organizationId,
      settings: featureStatus.settings,
    });

    return NextResponse.json({
      success: true,
      ...workspace,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePostCodeLinkAction(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "draft" });
    const rawBody = await req.json().catch(() => ({}));
    const parsed = codeLinkActionBodySchema.parse(rawBody);

    const saved = await confirmOrRejectCodeLink({
      db,
      tenant,
      ...parsed,
    });

    return NextResponse.json({
      success: true,
      message:
        parsed.action === "confirm"
          ? "Vínculo de código confirmado manualmente com sucesso."
          : "Sugestão de vínculo rejeitada.",
      link: saved,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handlePostCodeLinksImport(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "draft" });

    const contentType = req.headers.get("content-type") || "";
    let buffer: Buffer;
    let fileName = "importacao-de-para.csv";
    let mode: "preview" | "commit" = "preview";

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      const rawMode = String(form.get("mode") || "preview").toLowerCase();
      mode = rawMode === "commit" ? "commit" : "preview";

      if (!file || typeof (file as Blob).arrayBuffer !== "function") {
        throw new PricingApiError(
          400,
          "MISSING_FILE",
          "Selecione uma planilha (.xlsx ou .csv) para importar os vínculos."
        );
      }
      fileName = (file as File).name || fileName;
      const ab = await (file as Blob).arrayBuffer();
      buffer = Buffer.from(ab);
    } else {
      const body = await req.json().catch(() => ({}));
      if (!body || typeof body.contentBase64 !== "string") {
        throw new PricingApiError(
          400,
          "MISSING_FILE",
          "Envie a planilha via multipart/form-data (campo file) ou contentBase64."
        );
      }
      fileName = typeof body.fileName === "string" ? body.fileName : fileName;
      mode = body.mode === "commit" ? "commit" : "preview";
      buffer = Buffer.from(body.contentBase64, "base64");
    }

    const result = await processCodeLinksSpreadsheetImport({
      db,
      tenant,
      buffer,
      fileName,
      mode,
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}

export async function handleGetMlReadOnlyQuote(
  req: NextRequest,
  deps?: PricingHandlerDeps
): Promise<NextResponse> {
  try {
    const { db, auth } = await resolveDeps(deps);
    const { tenant } = await requirePricingAccess({ db, auth, action: "read" });

    const sp = req.nextUrl.searchParams;
    const parsed = mlReadOnlyQuoteQuerySchema.parse({
      canonicalListingKey: sp.get("canonicalListingKey") ?? "",
      sellerId: sp.get("sellerId") ?? "",
      externalItemId: sp.get("externalItemId") ?? "",
      simulatedPriceRs: sp.get("simulatedPriceRs") ?? "",
      listingType: sp.get("listingType") ?? undefined,
      categoryId: sp.get("categoryId") ?? undefined,
      freeShipping: sp.get("freeShipping") ?? undefined,
    });

    const resolveAccessToken = async (sellerId: string) => {
      if (deps?.resolveMlToken) {
        return deps.resolveMlToken(tenant.userId, tenant.organizationId, sellerId);
      }
      return getActiveMarketplaceToken(
        "mercadolivre",
        { userId: tenant.userId, organizationId: tenant.organizationId },
        sellerId
      );
    };

    const quote = await quoteMlFeeAndShippingReadOnly({
      db,
      tenant,
      ...parsed,
      resolveAccessToken,
      fetchFn: deps?.fetchFn,
      rateLimitMaxPerUser: deps?.mlQuoteRateLimitMaxPerUser,
      rateLimitMaxPerOrg: deps?.mlQuoteRateLimitMaxPerOrg,
    });

    return NextResponse.json({
      success: true,
      quote,
    });
  } catch (err) {
    return handlePricingRouteError(err);
  }
}
