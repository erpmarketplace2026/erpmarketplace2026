import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { AuthContext } from "@/lib/auth/context";
import { buildDefaultPricingOrgSettings, type PricingDbClient } from "../feature-flag";
import {
  evaluatePricingPageState,
  resolveServerPricingPageAccess,
  shouldDisplayPricingInSidebar,
} from "../page-guard";
import {
  buildDeParaCsvTemplate,
  computeCommissionAmountFromPct,
  computeCommissionPctFromAmount,
  formatCurrencyPtBr,
  formatOriginLabelPtBr,
  formatPctPtBr,
  groupPricingListingsForDisplay,
  pctInputToRatioString,
  ratioStringToPctInput,
} from "../pricing-client";
import type { PricingListingRowDto } from "../pricing-repository";

const ORG_A = "11111111-1111-4111-8111-111111111111";

const MASTER_AUTH: AuthContext = {
  userId: "u-master",
  email: "admin@empresa.com.br",
  organizationId: ORG_A,
  role: "master_admin",
};

const FINANCE_AUTH: AuthContext = {
  userId: "u-fin",
  email: "financeiro@empresa.com.br",
  organizationId: ORG_A,
  role: "finance",
};

const READONLY_AUTH: AuthContext = {
  userId: "u-ro",
  email: "consulta@empresa.com.br",
  organizationId: ORG_A,
  role: "read_only",
};

test("Fase 4 Server Guard & Sidebar: fail-closed sem login, sem migration e com flag desligada; libera permissões exatas quando ligada", async () => {
  const defaultSettings = buildDefaultPricingOrgSettings(ORG_A);

  // 1. Não autenticado => redireciona para /login?redirect=/precificacao
  const unauth = evaluatePricingPageState({ auth: null, featureStatus: null });
  assert.equal(unauth.allowed, false);
  if (!unauth.allowed && unauth.reason === "unauthenticated") {
    assert.equal(unauth.redirectTo, "/login?redirect=/precificacao");
  } else {
    assert.fail("Esperado redirecionamento para login");
  }

  // 2. Sem migration aplicada (42P01 no banco) => bloqueia rota com migration_pending sem lançar exceção
  const fakeMissingSchemaDb: PricingDbClient = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: null,
            error: { code: "42P01", message: 'relation "pricing_org_settings" does not exist' },
          }),
        }),
      }),
    }),
  };

  const migPending = await resolveServerPricingPageAccess({
    db: fakeMissingSchemaDb,
    auth: MASTER_AUTH,
  });
  assert.equal(migPending.allowed, false);
  if (!migPending.allowed && migPending.reason !== "unauthenticated") {
    assert.equal(migPending.reason, "migration_pending");
    assert.equal(migPending.canManageFlagInSettings, true);
  }

  // 3. Flag desligada => bloqueia finance (sem atalho de config) e master_admin (com atalho de config)
  const flagOffFinance = evaluatePricingPageState({
    auth: FINANCE_AUTH,
    featureStatus: {
      schemaReady: true,
      enabled: false,
      forcedDisabledByEnv: false,
      settings: defaultSettings,
    },
  });
  assert.equal(flagOffFinance.allowed, false);
  if (!flagOffFinance.allowed && flagOffFinance.reason !== "unauthenticated") {
    assert.equal(flagOffFinance.reason, "feature_disabled");
    assert.equal(flagOffFinance.canManageFlagInSettings, false);
  }

  const flagOffMaster = evaluatePricingPageState({
    auth: MASTER_AUTH,
    featureStatus: {
      schemaReady: true,
      enabled: false,
      forcedDisabledByEnv: false,
      settings: defaultSettings,
    },
  });
  assert.equal(flagOffMaster.allowed, false);
  if (!flagOffMaster.allowed && flagOffMaster.reason !== "unauthenticated") {
    assert.equal(flagOffMaster.reason, "feature_disabled");
    assert.equal(flagOffMaster.canManageFlagInSettings, true);
  }

  // 4. Flag ligada => libera workspace com matriz RBAC exata por papel
  const enabledStatus = {
    schemaReady: true,
    enabled: true,
    forcedDisabledByEnv: false,
    settings: { ...defaultSettings, module_enabled: true },
  };

  const roAllowed = evaluatePricingPageState({
    auth: READONLY_AUTH,
    featureStatus: enabledStatus,
  });
  assert.equal(roAllowed.allowed, true);
  if (roAllowed.allowed) {
    assert.equal(roAllowed.permissions.canRead, true);
    assert.equal(roAllowed.permissions.canSimulate, true);
    assert.equal(roAllowed.permissions.canSaveSimulation, false);
    assert.equal(roAllowed.permissions.canDraft, false);
    assert.equal(roAllowed.permissions.canPublish, false);
    assert.equal(roAllowed.permissions.canToggleFlag, false);
  }

  const finAllowed = evaluatePricingPageState({
    auth: FINANCE_AUTH,
    featureStatus: enabledStatus,
  });
  assert.equal(finAllowed.allowed, true);
  if (finAllowed.allowed) {
    assert.equal(finAllowed.permissions.canSaveSimulation, true);
    assert.equal(finAllowed.permissions.canDraft, true);
    assert.equal(finAllowed.permissions.canPublish, false);
    assert.equal(finAllowed.permissions.canToggleFlag, false);
  }

  // 5. Sidebar fail-closed
  assert.equal(shouldDisplayPricingInSidebar(null), false);
  assert.equal(shouldDisplayPricingInSidebar(undefined), false);
  assert.equal(shouldDisplayPricingInSidebar({ schemaReady: false, enabled: true }), false);
  assert.equal(shouldDisplayPricingInSidebar({ schemaReady: true, enabled: false }), false);
  assert.equal(shouldDisplayPricingInSidebar({ schemaReady: true, enabled: true }), true);
});

test("Fase 4 UI Helpers: formatação textual pt-BR sem float binário, conversão % <-> razão e agrupamento visual ML Clássico/Premium/Shopee", () => {
  assert.equal(formatCurrencyPtBr("1545.00"), "R$ 1.545,00");
  assert.equal(formatCurrencyPtBr("38.15"), "R$ 38,15");
  assert.equal(formatCurrencyPtBr("-12.5"), "- R$ 12,50");
  assert.equal(formatCurrencyPtBr(null), "—");

  assert.equal(formatPctPtBr("45.06"), "45,06%");
  assert.equal(formatPctPtBr("9.25", 2), "9,25%");

  assert.equal(ratioStringToPctInput("0.0925"), "9.25");
  assert.equal(ratioStringToPctInput("0.7738"), "77.38");
  assert.equal(pctInputToRatioString("9,25"), "0.0925");
  assert.equal(pctInputToRatioString("77.38"), "0.7738");

  // Sincronia bidirecional Comissão (%) <-> Comissão (R$) em ponto fixo (ex.: MLB1391359316 a R$ 20,32 e 11,50% = R$ 2,34)
  assert.equal(computeCommissionAmountFromPct("20.32", "11.50"), "2.34");
  assert.equal(computeCommissionAmountFromPct("23,10", "11,50"), "2.66");
  assert.equal(computeCommissionPctFromAmount("20.32", "2.34"), "11.52");
  assert.equal(computeCommissionPctFromAmount("100.00", "16.50"), "16.50");

  assert.equal(formatOriginLabelPtBr("ml_derived_estimate"), "Estimativa derivada ML");
  assert.equal(formatOriginLabelPtBr("shopee_store_rule"), "Regra editável da loja Shopee");

  const csvTemplate = buildDeParaCsvTemplate();
  assert.ok(csvTemplate.includes("sku_interno;codigo_protheus;sku_ml;sku_shopee;seller_id"));

  // Agrupamento visual por Produto Interno ERP mantendo Clássico, Premium e Shopee separados dentro do grupo
  const makeStubRow = (
    overrides: Partial<PricingListingRowDto>
  ): PricingListingRowDto =>
    ({
      canonicalListingKey: "mercadolivre:1001:MLB1:root",
      visualGroupKey: "fam:1",
      platform: "mercadolivre",
      sellerId: "1001",
      storeName: "Loja ML",
      externalItemId: "MLB1",
      externalVariationId: "root",
      variationName: null,
      variationPendingSync: false,
      sku: "SKU-01",
      title: "Produto Teste",
      thumbnailUrl: null,
      permalink: null,
      listingTypeLabel: "Clássico",
      status: "active",
      lastSyncedAt: null,
      baseFullPriceRs: "100.00",
      promoPriceRs: null,
      activePriceRs: "100.00",
      selectedPriceRs: "100.00",
      selectedPriceMode: "base_full",
      hasActivePromotion: false,
      promoBadgeLabel: null,
      internalProductId: "prod-1",
      internalProductSku: "ERP-SKU-01",
      internalProductName: "Transformador 2000VA",
      selectedProfileId: null,
      selectedProfileName: null,
      selectedProfileVersion: null,
      marketplaceInputs: { commissionPctPoints: "11.5" },
      shopeeHistoricalReference: null,
      costRs: null,
      costOrigin: null,
      costUpdatedAt: null,
      ipiPctPoints: null,
      ipiOrigin: null,
      ipiUpdatedAt: null,
      hasProtheusDivergence: false,
      semaphore: "pending",
      calculation: {
        status: "pending",
        pendingReasons: ["MISSING_COST"],
        warnings: [],
        message: "Custo pendente",
      },
      ...overrides,
    }) as PricingListingRowDto;

  const grouped = groupPricingListingsForDisplay([
    makeStubRow({
      canonicalListingKey: "mercadolivre:1001:MLB1:root",
      listingTypeLabel: "Clássico",
    }),
    makeStubRow({
      canonicalListingKey: "mercadolivre:1001:MLB2:root",
      externalItemId: "MLB2",
      listingTypeLabel: "Premium",
    }),
    makeStubRow({
      canonicalListingKey: "shopee:2001:777:root",
      platform: "shopee",
      externalItemId: "777",
      listingTypeLabel: "Shopee",
    }),
  ]);

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].items.length, 3);
  assert.equal(grouped[0].internalProductSku, "ERP-SKU-01");
});

test("Fase 4 Auditoria Estática de Componentes UI: zero eval, zero chamadas diretas a marketplaces no cliente e zero paleta proibida", () => {
  const repoRoot = path.resolve(__dirname, "../../../../../..");
  const uiFiles = [
    path.join(repoRoot, "apps/web/src/app/precificacao/page.tsx"),
    path.join(repoRoot, "apps/web/src/components/precificacao/PrecificacaoWorkspace.tsx"),
    path.join(repoRoot, "apps/web/src/components/precificacao/ListingsAndSimulatorTab.tsx"),
    path.join(repoRoot, "apps/web/src/components/precificacao/ListingSimulationDrawer.tsx"),
    path.join(repoRoot, "apps/web/src/components/precificacao/ProfilesAndFormulasTab.tsx"),
    path.join(repoRoot, "apps/web/src/components/precificacao/CodeLinksDeParaTab.tsx"),
    path.join(repoRoot, "apps/web/src/components/precificacao/PricingFeatureFlagPanel.tsx"),
  ];

  for (const file of uiFiles) {
    assert.ok(fs.existsSync(file), `Arquivo UI esperado ausente: ${file}`);
    const src = fs.readFileSync(file, "utf8");
    assert.equal(/\beval\s*\(/.test(src), false, `Proibido eval() em ${file}`);
    assert.equal(/\bnew\s+Function\s*\(/.test(src), false, `Proibido new Function() em ${file}`);
    assert.equal(
      /api\.mercadolibre\.com|partner\.shopeemobile\.com/i.test(src),
      false,
      `Componente cliente não deve chamar APIs externas direto (${file})`
    );
    assert.equal(
      /\b(?:purple|violet|indigo|fuchsia)-\d{2,3}\b/.test(src),
      false,
      `Paleta deve seguir o padrão corporativo do ERP sem roxo/indigo (${file})`
    );
  }
});
