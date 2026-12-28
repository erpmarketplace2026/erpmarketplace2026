import type { AuthContext } from "@/lib/auth/context";
import {
  getPricingFeatureStatus,
  hasPricingPermission,
  isPricingMasterAdmin,
  type PricingDbClient,
  type PricingFeatureStatusResult,
  type PricingOrgSettings,
} from "./feature-flag";

export type PricingPageAccessOutcome =
  | {
      allowed: false;
      reason: "unauthenticated";
      redirectTo: string;
    }
  | {
      allowed: false;
      reason: "missing_organization" | "migration_pending" | "feature_disabled" | "forbidden_role";
      canManageFlagInSettings: boolean;
      forcedDisabledByEnv: boolean;
      title: string;
      description: string;
    }
  | {
      allowed: true;
      organizationId: string;
      role: string;
      isMasterAdmin: boolean;
      permissions: {
        canRead: boolean;
        canSimulate: boolean;
        canSaveSimulation: boolean;
        canDraft: boolean;
        canPublish: boolean;
        canToggleFlag: boolean;
      };
      settings: PricingOrgSettings;
    };

/**
 * Avalia de forma estritamente FAIL-CLOSED no servidor se a rota `/precificacao`
 * pode renderizar o workspace ou se deve bloquear a página sem afetar o ERP.
 */
export function evaluatePricingPageState(params: {
  auth: AuthContext | null;
  featureStatus: PricingFeatureStatusResult | null;
}): PricingPageAccessOutcome {
  const { auth, featureStatus } = params;

  if (!auth || !auth.userId) {
    return {
      allowed: false,
      reason: "unauthenticated",
      redirectTo: "/login?redirect=/precificacao",
    };
  }

  if (!auth.organizationId || !auth.organizationId.trim()) {
    return {
      allowed: false,
      reason: "missing_organization",
      canManageFlagInSettings: false,
      forcedDisabledByEnv: false,
      title: "Organização não vinculada",
      description:
        "Sua conta ainda não está associada a uma organização ativa para consultar o módulo de precificação.",
    };
  }

  const master = isPricingMasterAdmin(auth);

  if (!hasPricingPermission(auth, "read")) {
    return {
      allowed: false,
      reason: "forbidden_role",
      canManageFlagInSettings: master,
      forcedDisabledByEnv: Boolean(featureStatus?.forcedDisabledByEnv),
      title: "Acesso restrito",
      description:
        "Seu perfil de usuário não possui permissão para acessar o módulo de Precificação e Margem de Contribuição.",
    };
  }

  if (!featureStatus || !featureStatus.schemaReady) {
    return {
      allowed: false,
      reason: "migration_pending",
      canManageFlagInSettings: master,
      forcedDisabledByEnv: Boolean(featureStatus?.forcedDisabledByEnv),
      title: "Módulo de Precificação indisponível (migração pendente)",
      description:
        "As tabelas do módulo de precificação ainda não foram aplicadas neste banco de dados. O restante do ERP segue operando normalmente.",
    };
  }

  if (!featureStatus.enabled) {
    return {
      allowed: false,
      reason: "feature_disabled",
      canManageFlagInSettings: master,
      forcedDisabledByEnv: featureStatus.forcedDisabledByEnv,
      title: "Módulo de Precificação desativado para esta organização",
      description: featureStatus.forcedDisabledByEnv
        ? "O módulo está temporariamente bloqueado pela variável de ambiente de contingência no servidor."
        : master
        ? "A feature flag deste módulo inicia desligada por segurança. Você pode ativá-la sem deploy em Configurações & APIs → Módulo de Precificação."
        : "Este módulo está desligado para sua organização. Solicite a ativação ao Administrador Mestre (master_admin).",
    };
  }

  return {
    allowed: true,
    organizationId: auth.organizationId,
    role: auth.role,
    isMasterAdmin: master,
    permissions: {
      canRead: hasPricingPermission(auth, "read"),
      canSimulate: hasPricingPermission(auth, "simulate"),
      canSaveSimulation: hasPricingPermission(auth, "save_simulation"),
      canDraft: hasPricingPermission(auth, "draft"),
      canPublish: hasPricingPermission(auth, "publish"),
      canToggleFlag: hasPricingPermission(auth, "toggle_flag"),
    },
    settings: featureStatus.settings,
  };
}

export async function resolveServerPricingPageAccess(params: {
  db: PricingDbClient;
  auth: AuthContext | null;
}): Promise<PricingPageAccessOutcome> {
  if (!params.auth || !params.auth.userId || !params.auth.organizationId) {
    return evaluatePricingPageState({ auth: params.auth, featureStatus: null });
  }

  const featureStatus = await getPricingFeatureStatus(
    params.db,
    params.auth.organizationId
  );
  return evaluatePricingPageState({ auth: params.auth, featureStatus });
}

/**
 * Regra fail-closed do item da Sidebar: só exibe o link quando a API confirmar
 * explicitamente `schemaReady === true && enabled === true`.
 */
export function shouldDisplayPricingInSidebar(
  status: { schemaReady?: boolean; enabled?: boolean } | null | undefined
): boolean {
  return Boolean(status && status.schemaReady === true && status.enabled === true);
}
