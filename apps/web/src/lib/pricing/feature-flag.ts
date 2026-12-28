import { SUPER_ADMIN_EMAIL, type AuthContext } from "@/lib/auth/context";
import { isMissingColumnError, isMissingTableError } from "@/lib/mercadolivre/tenant-scope";
import type { PsychologicalRoundingMode } from "./decimal";

export interface PricingQueryResult<T = any> {
  data: T | null;
  error: { code?: string; message?: string } | null;
}

export interface PricingDbClient {
  from: (table: string) => any;
}

export interface PricingTenantAuthContext {
  userId: string;
  email: string | null;
  organizationId: string;
  role: string;
}

export interface PricingOrgSettings {
  organization_id: string;
  module_enabled: boolean;
  semaphore_red_max_pct: string;
  semaphore_yellow_max_pct: string;
  stale_sync_threshold_hours: number;
  default_rounding_mode: PsychologicalRoundingMode;
  updated_by: string | null;
  updated_at: string | null;
}

export type PricingPermissionAction =
  | "read"
  | "simulate"
  | "save_simulation"
  | "draft"
  | "publish"
  | "toggle_flag";

export type PricingAuditActionType =
  | "feature_flag_toggled"
  | "org_settings_updated"
  | "formula_draft_saved"
  | "formula_version_published"
  | "formula_toggled"
  | "profile_draft_saved"
  | "profile_version_published"
  | "profile_toggled"
  | "fee_rule_updated"
  | "code_link_confirmed"
  | "code_link_rejected"
  | "code_links_bulk_imported"
  | "sku_cost_updated"
  | "protheus_divergence_resolved"
  | "listing_products_linked"
  | "listing_products_unlinked";

export class PricingApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "PricingApiError";
    this.status = status;
    this.code = code;
  }
}

export function buildDefaultPricingOrgSettings(organizationId: string): PricingOrgSettings {
  return {
    organization_id: organizationId,
    module_enabled: false,
    semaphore_red_max_pct: "10.00",
    semaphore_yellow_max_pct: "20.00",
    stale_sync_threshold_hours: 48,
    default_rounding_mode: "cents_90_up",
    updated_by: null,
    updated_at: null,
  };
}

export function isPricingMasterAdmin(ctx: Pick<AuthContext, "role" | "email">): boolean {
  return (
    ctx.role === "master_admin" ||
    Boolean(ctx.email && ctx.email.toLowerCase() === SUPER_ADMIN_EMAIL)
  );
}

export function hasPricingPermission(
  ctx: Pick<AuthContext, "role" | "email">,
  action: PricingPermissionAction
): boolean {
  if (isPricingMasterAdmin(ctx)) {
    return true;
  }

  switch (action) {
    case "toggle_flag":
    case "publish":
      // Regra aprovada: publicar perfil/fórmula e alternar a feature flag SOMENTE master_admin
      return false;

    case "draft":
    case "save_simulation":
      // Regra aprovada: finance (e admin) salvam simulações, criam rascunhos e gerenciam custos/vínculos
      return ctx.role === "admin" || ctx.role === "finance";

    case "simulate":
    case "read":
      // Regra aprovada: demais papéis (incluindo read_only) visualizam e simulam sem salvar
      return (
        ctx.role === "admin" ||
        ctx.role === "finance" ||
        ctx.role === "operator" ||
        ctx.role === "read_only"
      );
  }
}

export function isPricingForceDisabledByEnv(): boolean {
  return (
    process.env.PRICING_MODULE_FORCE_DISABLED === "true" ||
    process.env.NEXT_PUBLIC_FEATURE_PRICING_DISABLED === "true"
  );
}

export interface PricingFeatureStatusResult {
  schemaReady: boolean;
  enabled: boolean;
  forcedDisabledByEnv: boolean;
  settings: PricingOrgSettings;
}

/**
 * Consulta o estado da feature flag da organização de forma estritamente FAIL-CLOSED:
 * - Se variável de ambiente de emergência estiver ativa => `enabled: false`.
 * - Se a migration ainda não foi aplicada (`42P01` / `PGRST205`) => `schemaReady: false, enabled: false`
 *   sem lançar exceção e sem quebrar o restante do ERP.
 * - Se qualquer erro de banco ocorrer ou não houver linha para a organização => `enabled: false`.
 */
export async function getPricingFeatureStatus(
  db: PricingDbClient,
  organizationId: string
): Promise<PricingFeatureStatusResult> {
  const defaults = buildDefaultPricingOrgSettings(organizationId);
  const forcedDisabled = isPricingForceDisabledByEnv();

  if (!organizationId || !organizationId.trim()) {
    return {
      schemaReady: false,
      enabled: false,
      forcedDisabledByEnv: forcedDisabled,
      settings: defaults,
    };
  }

  try {
    const { data, error } = await db
      .from("pricing_org_settings")
      .select("*")
      .eq("organization_id", organizationId)
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error) || isMissingColumnError(error)) {
        return {
          schemaReady: false,
          enabled: false,
          forcedDisabledByEnv: forcedDisabled,
          settings: defaults,
        };
      }
      // Fail-closed em qualquer erro inesperado
      return {
        schemaReady: false,
        enabled: false,
        forcedDisabledByEnv: forcedDisabled,
        settings: defaults,
      };
    }

    if (!data) {
      return {
        schemaReady: true,
        enabled: false,
        forcedDisabledByEnv: forcedDisabled,
        settings: defaults,
      };
    }

    const settings: PricingOrgSettings = {
      organization_id: organizationId,
      module_enabled: Boolean(data.module_enabled),
      semaphore_red_max_pct: String(data.semaphore_red_max_pct ?? "10.00"),
      semaphore_yellow_max_pct: String(data.semaphore_yellow_max_pct ?? "20.00"),
      stale_sync_threshold_hours: Number(data.stale_sync_threshold_hours ?? 48),
      default_rounding_mode: (data.default_rounding_mode ??
        "cents_90_up") as PsychologicalRoundingMode,
      updated_by: data.updated_by ? String(data.updated_by) : null,
      updated_at: data.updated_at ? String(data.updated_at) : null,
    };

    return {
      schemaReady: true,
      enabled: !forcedDisabled && settings.module_enabled,
      forcedDisabledByEnv: forcedDisabled,
      settings,
    };
  } catch {
    return {
      schemaReady: false,
      enabled: false,
      forcedDisabledByEnv: forcedDisabled,
      settings: defaults,
    };
  }
}

/**
 * Guard central fail-closed obrigatório em TODAS as rotas `/api/pricing/*` e páginas do módulo:
 * 1. Exige usuário autenticado (`401`).
 * 2. Exige `organizationId` obrigatório (`403` — impede qualquer vazamento sem tenant).
 * 3. Verifica permissão RBAC da ação (`403`).
 * 4. Verifica se a migration foi aplicada (`503` se pendente) e se a feature flag está ligada (`403` se desligada),
 *    exceto quando `allowWhenModuleDisabled = true` (usado exclusivamente em `/api/pricing/feature-status`).
 */
export async function requirePricingAccess(params: {
  db: PricingDbClient;
  auth: AuthContext | null;
  action: PricingPermissionAction;
  allowWhenModuleDisabled?: boolean;
}): Promise<{
  tenant: PricingTenantAuthContext;
  featureStatus: PricingFeatureStatusResult;
}> {
  const { db, auth, action, allowWhenModuleDisabled = false } = params;

  if (!auth || !auth.userId) {
    throw new PricingApiError(
      401,
      "UNAUTHENTICATED",
      "Sessão expirada ou não autenticada. Faça login novamente."
    );
  }

  if (!auth.organizationId || auth.organizationId.trim() === "") {
    throw new PricingApiError(
      403,
      "MISSING_ORGANIZATION",
      "Seu usuário não possui uma organização ativa vinculada para acessar o módulo de precificação."
    );
  }

  if (!hasPricingPermission(auth, action)) {
    const roleMessages: Record<PricingPermissionAction, string> = {
      toggle_flag:
        "Permissão negada: somente o Administrador Mestre (master_admin) pode ligar ou desligar o módulo de precificação.",
      publish:
        "Permissão negada: somente o Administrador Mestre (master_admin) pode publicar, reverter ou desativar versões oficiais de perfis e fórmulas.",
      draft:
        "Permissão negada: seu perfil de acesso não tem permissão para criar ou editar rascunhos, custos ou vínculos.",
      save_simulation:
        "Permissão negada: seu perfil de acesso é somente leitura e não pode salvar simulações ou fixar perfil no anúncio.",
      simulate:
        "Permissão negada para simular preços e margens neste módulo.",
      read: "Permissão negada para visualizar o módulo de precificação.",
    };
    throw new PricingApiError(403, "FORBIDDEN_ROLE", roleMessages[action]);
  }

  const tenant: PricingTenantAuthContext = {
    userId: auth.userId,
    email: auth.email,
    organizationId: auth.organizationId,
    role: auth.role,
  };

  const featureStatus = await getPricingFeatureStatus(db, tenant.organizationId);

  if (!allowWhenModuleDisabled) {
    if (!featureStatus.schemaReady) {
      throw new PricingApiError(
        503,
        "PRICING_MIGRATION_PENDING",
        "O módulo de precificação está indisponível porque a migração de banco de dados ainda não foi aplicada."
      );
    }

    if (!featureStatus.enabled) {
      throw new PricingApiError(
        403,
        "PRICING_FEATURE_DISABLED",
        "O módulo de precificação está desativado para esta organização."
      );
    }
  }

  return { tenant, featureStatus };
}

export async function recordPricingAuditLog(
  db: PricingDbClient,
  params: {
    tenant: PricingTenantAuthContext;
    actionType: PricingAuditActionType;
    entityType: string;
    entityId?: string | null;
    beforeState?: Record<string, unknown> | null;
    afterState?: Record<string, unknown> | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  const { error } = await db.from("pricing_audit_logs").insert({
    organization_id: params.tenant.organizationId,
    actor_user_id: params.tenant.userId,
    actor_email: params.tenant.email,
    actor_role: params.tenant.role,
    action_type: params.actionType,
    entity_type: params.entityType,
    entity_id: params.entityId ?? null,
    before_state: params.beforeState ?? null,
    after_state: params.afterState ?? null,
    metadata: params.metadata ?? {},
  });

  if (error) {
    throw new PricingApiError(
      500,
      "AUDIT_LOG_FAILED",
      `Falha ao registrar trilha de auditoria de precificação: ${error.message || "erro desconhecido"}`
    );
  }
}

export async function updatePricingOrgSettingsAndFlag(params: {
  db: PricingDbClient;
  auth: AuthContext | null;
  updates: {
    module_enabled?: boolean;
    semaphore_red_max_pct?: string;
    semaphore_yellow_max_pct?: string;
    stale_sync_threshold_hours?: number;
    default_rounding_mode?: PsychologicalRoundingMode;
  };
}): Promise<PricingFeatureStatusResult> {
  const { tenant, featureStatus } = await requirePricingAccess({
    db: params.db,
    auth: params.auth,
    action: "toggle_flag",
    allowWhenModuleDisabled: true,
  });

  if (!featureStatus.schemaReady) {
    throw new PricingApiError(
      503,
      "PRICING_MIGRATION_PENDING",
      "Não é possível alterar configurações de precificação antes de aplicar a migração SQL no Supabase."
    );
  }

  const prev = featureStatus.settings;
  const nextPayload = {
    organization_id: tenant.organizationId,
    module_enabled:
      params.updates.module_enabled !== undefined
        ? params.updates.module_enabled
        : prev.module_enabled,
    semaphore_red_max_pct:
      params.updates.semaphore_red_max_pct ?? prev.semaphore_red_max_pct,
    semaphore_yellow_max_pct:
      params.updates.semaphore_yellow_max_pct ?? prev.semaphore_yellow_max_pct,
    stale_sync_threshold_hours:
      params.updates.stale_sync_threshold_hours ?? prev.stale_sync_threshold_hours,
    default_rounding_mode:
      params.updates.default_rounding_mode ?? prev.default_rounding_mode,
    updated_by: tenant.userId,
    updated_at: new Date().toISOString(),
  };

  const { error } = await params.db
    .from("pricing_org_settings")
    .upsert(nextPayload, { onConflict: "organization_id" });

  if (error) {
    throw new PricingApiError(
      500,
      "SETTINGS_UPDATE_FAILED",
      `Erro ao salvar configurações do módulo de precificação: ${error.message}`
    );
  }

  const flagChanged = prev.module_enabled !== nextPayload.module_enabled;
  await recordPricingAuditLog(params.db, {
    tenant,
    actionType: flagChanged ? "feature_flag_toggled" : "org_settings_updated",
    entityType: "pricing_org_settings",
    entityId: tenant.organizationId,
    beforeState: prev as unknown as Record<string, unknown>,
    afterState: nextPayload as unknown as Record<string, unknown>,
  });

  return getPricingFeatureStatus(params.db, tenant.organizationId);
}
