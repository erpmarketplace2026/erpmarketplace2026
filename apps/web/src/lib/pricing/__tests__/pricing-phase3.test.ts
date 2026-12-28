import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import type { AuthContext } from "@/lib/auth/context";
import {
  handleGetCodeLinks,
  handleGetFeatureStatus,
  handleGetFormulas,
  handleGetMlReadOnlyQuote,
  handleGetPricingListings,
  handleGetProfiles,
  handleGetSavedSimulations,
  handlePatchFeatureStatus,
  handlePatchFormulaManage,
  handlePatchProfileManage,
  handlePostCodeLinkAction,
  handlePostCodeLinksImport,
  handlePostFormulaDraft,
  handlePostFormulaPreview,
  handlePostPricingSimulation,
  handlePostProfile,
  handlePostSkuCosts,
  handlePutProfileDraft,
} from "../api-handlers";
import { reconcileIncomingProtheusValues } from "../protheus-contract";
import { resetMlQuoteRateLimiterForTests } from "../ml-readonly-quote";
import type { PricingDbClient } from "../feature-flag";

// ============================================================================
// SIMULADOR IN-MEMORY DO SUPABASE SERVICE ROLE (SEM RLS AUTOMÁTICO + TRIGGERS)
// Permite testar vazamento via `service_role`, triggers de imutabilidade e `42P01`
// ============================================================================

class FakeSupabaseServiceRoleDb implements PricingDbClient {
  public tables = new Map<string, Array<Record<string, any>>>();
  public missingPricingSchema = false;

  constructor(initialData?: Record<string, Array<Record<string, any>>>) {
    if (initialData) {
      for (const [tbl, rows] of Object.entries(initialData)) {
        this.tables.set(
          tbl,
          rows.map((r) => JSON.parse(JSON.stringify(r)))
        );
      }
    }
  }

  public getRows(table: string): Array<Record<string, any>> {
    if (!this.tables.has(table)) {
      this.tables.set(table, []);
    }
    return this.tables.get(table)!;
  }

  public from(table: string) {
    const self = this;

    class FakeQueryBuilder {
      private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
      private payload: any = null;
      private upsertConflictCols: string[] = [];
      private filters: Array<(row: Record<string, any>) => boolean> = [];
      private orderSpecs: Array<{ col: string; ascending: boolean }> = [];
      private rangeSpec: { from: number; to: number } | null = null;
      private limitCount: number | null = null;
      private returnMode: "many" | "single" | "maybeSingle" = "many";

      public select(_cols = "*") {
        return this;
      }

      public insert(values: any) {
        this.op = "insert";
        this.payload = values;
        return this;
      }

      public update(values: any) {
        this.op = "update";
        this.payload = values;
        return this;
      }

      public upsert(values: any, opts?: { onConflict?: string }) {
        this.op = "upsert";
        this.payload = values;
        this.upsertConflictCols = (opts?.onConflict || "id")
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean);
        return this;
      }

      public delete() {
        this.op = "delete";
        return this;
      }

      public eq(col: string, val: any) {
        this.filters.push((r) => String(r[col] ?? "") === String(val ?? ""));
        return this;
      }

      public neq(col: string, val: any) {
        this.filters.push((r) => String(r[col] ?? "") !== String(val ?? ""));
        return this;
      }

      public order(col: string, opts?: { ascending?: boolean }) {
        this.orderSpecs.push({ col, ascending: opts?.ascending !== false });
        return this;
      }

      public range(from: number, to: number) {
        this.rangeSpec = { from, to };
        return this;
      }

      public limit(n: number) {
        this.limitCount = n;
        return this;
      }

      public single() {
        this.returnMode = "single";
        return this;
      }

      public maybeSingle() {
        this.returnMode = "maybeSingle";
        return this;
      }

      private executeSync(): { data: any; error: any } {
        if (self.missingPricingSchema && table.startsWith("pricing_")) {
          return {
            data: null,
            error: {
              code: "42P01",
              message: `relation "public.${table}" does not exist`,
            },
          };
        }

        const store = self.getRows(table);
        const nowIso = new Date().toISOString();

        if (this.op === "insert") {
          const items = Array.isArray(this.payload) ? this.payload : [this.payload];
          const inserted: Array<Record<string, any>> = [];
          for (const raw of items) {
            const clone = JSON.parse(JSON.stringify(raw));
            if (!clone.id && table !== "pricing_org_settings") {
              clone.id = crypto.randomUUID();
            }
            if (!clone.created_at) clone.created_at = nowIso;
            if (!clone.updated_at) clone.updated_at = nowIso;
            store.push(clone);
            inserted.push(clone);
          }
          return this.formatReturn(inserted);
        }

        if (this.op === "upsert") {
          const items = Array.isArray(this.payload) ? this.payload : [this.payload];
          const out: Array<Record<string, any>> = [];
          for (const raw of items) {
            const clone = JSON.parse(JSON.stringify(raw));
            const existingIdx = store.findIndex((row) =>
              this.upsertConflictCols.every(
                (c) => String(row[c] ?? "") === String(clone[c] ?? "")
              )
            );
            if (existingIdx >= 0) {
              const updated = {
                ...store[existingIdx],
                ...clone,
                updated_at: nowIso,
              };
              store[existingIdx] = updated;
              out.push(updated);
            } else {
              if (!clone.id && table !== "pricing_org_settings") {
                clone.id = crypto.randomUUID();
              }
              if (!clone.created_at) clone.created_at = nowIso;
              if (!clone.updated_at) clone.updated_at = nowIso;
              store.push(clone);
              out.push(clone);
            }
          }
          return this.formatReturn(out);
        }

        if (this.op === "update") {
          const updatedRows: Array<Record<string, any>> = [];
          for (let i = 0; i < store.length; i++) {
            const row = store[i];
            if (!this.filters.every((fn) => fn(row))) continue;

            // Simula os triggers PostgreSQL `trg_pricing_*_versions_immutable`
            if (
              (table === "pricing_formula_versions" ||
                table === "pricing_profile_versions") &&
              (row.status === "published" || row.status === "archived")
            ) {
              const attemptedKeys = Object.keys(this.payload || {});
              const onlyArchiving =
                attemptedKeys.length === 1 &&
                attemptedKeys[0] === "status" &&
                this.payload.status === "archived";
              if (!onlyArchiving) {
                return {
                  data: null,
                  error: {
                    code: "P0001",
                    message: `Versão publicada em ${table} é imutável; crie uma nova versão para editar.`,
                  },
                };
              }
            }

            const next = {
              ...row,
              ...JSON.parse(JSON.stringify(this.payload)),
              updated_at: nowIso,
            };
            store[i] = next;
            updatedRows.push(next);
          }
          return this.formatReturn(updatedRows);
        }

        if (this.op === "delete") {
          const kept: Array<Record<string, any>> = [];
          const deleted: Array<Record<string, any>> = [];
          for (const row of store) {
            if (this.filters.every((fn) => fn(row))) {
              if (
                (table === "pricing_formula_versions" ||
                  table === "pricing_profile_versions") &&
                (row.status === "published" || row.status === "archived")
              ) {
                return {
                  data: null,
                  error: {
                    code: "P0001",
                    message: `Versão publicada em ${table} é imutável e não pode ser excluída.`,
                  },
                };
              }
              deleted.push(row);
            } else {
              kept.push(row);
            }
          }
          self.tables.set(table, kept);
          return this.formatReturn(deleted);
        }

        // `select`
        let matched = store.filter((r) => this.filters.every((fn) => fn(r)));

        if (this.orderSpecs.length > 0) {
          matched = [...matched].sort((a, b) => {
            for (const spec of this.orderSpecs) {
              const va = a[spec.col];
              const vb = b[spec.col];
              if (va === vb) continue;
              const cmp = va < vb ? -1 : 1;
              return spec.ascending ? cmp : -cmp;
            }
            return 0;
          });
        }

        if (this.rangeSpec) {
          matched = matched.slice(this.rangeSpec.from, this.rangeSpec.to + 1);
        } else if (this.limitCount !== null) {
          matched = matched.slice(0, this.limitCount);
        }

        return this.formatReturn(matched);
      }

      private formatReturn(rows: Array<Record<string, any>>) {
        const cloned = rows.map((r) => JSON.parse(JSON.stringify(r)));
        if (this.returnMode === "maybeSingle") {
          return { data: cloned[0] ?? null, error: null };
        }
        if (this.returnMode === "single") {
          if (cloned.length === 0) {
            return {
              data: null,
              error: { code: "PGRST116", message: "Nenhum registro retornado." },
            };
          }
          return { data: cloned[0], error: null };
        }
        return { data: cloned, error: null };
      }

      public then<TResult1 = any, TResult2 = never>(
        onfulfilled?: ((value: { data: any; error: any }) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
      ): Promise<TResult1 | TResult2> {
        return Promise.resolve(this.executeSync()).then(onfulfilled, onrejected);
      }
    }

    return new FakeQueryBuilder();
  }
}

function makeJsonReq(url: string, method: string, body?: unknown): NextRequest {
  return new NextRequest(new URL(url, "http://localhost:3000"), {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

const PROD_A1 = "aaaaaaaa-1111-4111-8111-111111111111";
const PROD_A2 = "aaaaaaaa-2222-4222-8222-222222222222";
const PROD_B1 = "bbbbbbbb-1111-4111-8111-111111111111";

const USERS = {
  orgAMaster: {
    userId: "u-a-master",
    email: "master@orga.com.br",
    organizationId: ORG_A,
    role: "master_admin",
  } satisfies AuthContext,
  orgAAdmin: {
    userId: "u-a-admin",
    email: "admin@orga.com.br",
    organizationId: ORG_A,
    role: "admin",
  } satisfies AuthContext,
  orgAFinance: {
    userId: "u-a-fin",
    email: "financeiro@orga.com.br",
    organizationId: ORG_A,
    role: "finance",
  } satisfies AuthContext,
  orgAReadOnly: {
    userId: "u-a-ro",
    email: "consulta@orga.com.br",
    organizationId: ORG_A,
    role: "read_only",
  } satisfies AuthContext,
  noOrgUser: {
    userId: "u-no-org",
    email: "semorg@teste.com",
    organizationId: null,
    role: "master_admin",
  } satisfies AuthContext,
  orgBMaster: {
    userId: "u-b-master",
    email: "master@orgb.com.br",
    organizationId: ORG_B,
    role: "master_admin",
  } satisfies AuthContext,
};

function createSeededMultiTenantDb(): FakeSupabaseServiceRoleDb {
  return new FakeSupabaseServiceRoleDb({
    marketplace_integrations: [
      {
        id: "int-ml-a",
        organization_id: ORG_A,
        platform: "mercadolivre",
        seller_id: "1001",
        account_name: "Loja ML Org A",
        is_active: true,
        status: "online",
      },
      {
        id: "int-shp-a",
        organization_id: ORG_A,
        platform: "shopee",
        seller_id: "2001",
        account_name: "Loja Shopee Org A",
        is_active: true,
        status: "online",
      },
      {
        id: "int-ml-b",
        organization_id: ORG_B,
        platform: "mercadolivre",
        seller_id: "9009",
        account_name: "Loja ML Org B",
        is_active: true,
        status: "online",
      },
    ],
    erp_products: [
      {
        id: PROD_A1,
        organization_id: ORG_A,
        product_type: "simple",
        code: "ERP-A1",
        sku: "SKU-REVENDA-01",
        ean: "7891234567890",
        name: "Transformador Autotransformador 2000VA Bivolt",
        status: "active",
        cost_category: "material",
        dimension_unit: "cm",
        weight_grams: 3800,
        uses_ppf_roll: false,
        manual_cost: 58.24,
        extra_cost: 0,
        total_cost: 58.24,
        photos: [],
        updated_at: "2026-12-23T15:00:00.000Z",
      },
      {
        id: PROD_A2,
        organization_id: ORG_A,
        product_type: "simple",
        code: "ERP-A2",
        sku: "SKU-PAINEL-02",
        ean: "7890000000022",
        name: "Painel Solar Monocristalino 550W",
        status: "active",
        cost_category: "material",
        dimension_unit: "cm",
        weight_grams: 22000,
        uses_ppf_roll: false,
        manual_cost: 931.36,
        extra_cost: 0,
        total_cost: 931.36,
        photos: [],
        updated_at: "2026-12-23T15:00:00.000Z",
      },
      {
        id: PROD_B1,
        organization_id: ORG_B,
        product_type: "simple",
        code: "ERP-B1",
        sku: "SKU-ORGB-SECRETO",
        ean: "7899999999999",
        name: "Produto Confidencial Org B",
        status: "active",
        cost_category: "material",
        dimension_unit: "cm",
        weight_grams: 500,
        uses_ppf_roll: false,
        manual_cost: 40.0,
        extra_cost: 0,
        total_cost: 40.0,
        photos: [],
        updated_at: "2026-12-23T15:00:00.000Z",
      },
    ],
    ml_variations: [
      {
        user_product_id: "MLBU111",
        family_id: "FAM1",
        organization_id: ORG_A,
        seller_id: "1001",
        variation_name: "Bivolt Preto",
        sku: "SKU-REVENDA-01",
      },
      {
        user_product_id: "MLBU999",
        family_id: "FAM9",
        organization_id: ORG_B,
        seller_id: "9009",
        variation_name: "Padrão Org B",
        sku: "SKU-ORGB-SECRETO",
      },
    ],
    ml_sale_options: [
      // Mesmo MLB555001 estará em ml_sale_options E no espelho my_listings para provar deduplicação!
      {
        item_id: "MLB555001",
        user_product_id: "MLBU111",
        family_id: "FAM1",
        organization_id: ORG_A,
        seller_id: "1001",
        title: "Transformador 2000VA Clássico Promo",
        listing_type_id: "gold_special",
        base_price: 89.9,
        promo_price: 59.9, // Preço promocional ativo < 79 => taxa fixa derivada R$ 6,00!
        active_price: 59.9,
        sale_fee_amount: 12.89, // 59.90 * 11.5% (6.89) + 6.00 fixo
        sale_fee_pct: 11.5,
        shipping_cost_amount: 0,
        free_shipping: false,
        status: "active",
        permalink: "https://produto.mercadolivre.com.br/MLB-555001",
        thumbnail_url: null,
        last_synced_at: "2026-12-23T18:00:00.000Z",
      },
      {
        item_id: "MLB555002",
        user_product_id: "MLBU111",
        family_id: "FAM1",
        organization_id: ORG_A,
        seller_id: "1001",
        title: "Transformador 2000VA Premium",
        listing_type_id: "gold_pro",
        base_price: 164.9,
        promo_price: null,
        active_price: 164.9,
        sale_fee_amount: 18.96,
        sale_fee_pct: 11.5,
        shipping_cost_amount: 20.45,
        free_shipping: true,
        status: "active",
        permalink: "https://produto.mercadolivre.com.br/MLB-555002",
        thumbnail_url: null,
        last_synced_at: "2026-12-23T18:00:00.000Z",
      },
      {
        item_id: "MLB999888",
        user_product_id: "MLBU999",
        family_id: "FAM9",
        organization_id: ORG_B,
        seller_id: "9009",
        title: "Anúncio Exclusivo da Org B",
        listing_type_id: "gold_special",
        base_price: 120.0,
        promo_price: null,
        active_price: 120.0,
        sale_fee_amount: 14.4,
        sale_fee_pct: 12.0,
        shipping_cost_amount: 15.0,
        free_shipping: true,
        status: "active",
        permalink: "https://produto.mercadolivre.com.br/MLB-999888",
        thumbnail_url: null,
        last_synced_at: "2026-12-23T18:00:00.000Z",
      },
    ],
    my_listings: [
      // Espelho duplicado de MLB555001 (deve ser descartado em favor de ml_sale_options)
      {
        id: "mirror-1",
        organization_id: ORG_A,
        platform: "mercadolivre",
        seller_id: "1001",
        store_name: "Loja ML Org A",
        external_id: "MLB555001",
        title: "Espelho Duplicado MLB555001",
        current_price: 89.9,
        status: "active",
        raw_data: { sku: "SKU-REVENDA-01" },
        updated_at: "2026-12-23T17:00:00.000Z",
      },
      // Anúncio Shopee pai-apenas sincronizado via API V2 (`variations: []`)
      {
        id: "shp-parent-only",
        organization_id: ORG_A,
        platform: "shopee",
        seller_id: "2001",
        store_name: "Loja Shopee Org A",
        external_id: "2001.777001",
        title: "Painel Solar Monocristalino 550W Oficial",
        current_price: 1545.0,
        sale_fee_pct: 20,
        sale_fee_amount: 309.0,
        shipping_cost: 0,
        free_shipping: true,
        variations: [],
        status: "active",
        raw_data: { sku: "SKU-PAINEL-02" },
        updated_at: "2026-12-23T18:00:00.000Z",
      },
    ],
    shopee_sales_orders: [
      {
        id: "shp-ord-1",
        organization_id: ORG_A,
        shop_id: "2001",
        item_id: "777001",
        gross_sale_amount: 1545.0,
        shopee_commission_pct: 14.5,
        shopee_commission_amount: 224.03,
        shopee_shipping_cost: 12.0,
        status: "delivered",
        order_date: "2026-12-22T12:00:00.000Z",
      },
    ],
  });
}

// ============================================================================
// 1. VALIDAÇÃO ESTÁTICA DA MIGRATION SQL E DO SCRIPT DE ROLLBACK
// ============================================================================

test("Fase 3 SQL: migration cria apenas tabelas pricing_* com organization_id NOT NULL, RLS, triggers de imutabilidade e rollback completo", () => {
  const repoRoot = path.resolve(__dirname, "../../../../../..");
  const migrationPath = path.join(
    repoRoot,
    "supabase",
    "migrations",
    "20261223200000_create_pricing_module_schema.sql"
  );
  const rollbackPath = path.join(
    repoRoot,
    "docs",
    "precificacao",
    "07-fase3-rollback-e-verificacao.sql"
  );

  const sql = fs.readFileSync(migrationPath, "utf8");
  const rollbackSql = fs.readFileSync(rollbackPath, "utf8");

  const expectedTables = [
    "pricing_org_settings",
    "pricing_formulas",
    "pricing_formula_versions",
    "pricing_profiles",
    "pricing_profile_versions",
    "pricing_product_costs",
    "pricing_code_links",
    "pricing_listing_overrides",
    "pricing_marketplace_fee_rules",
    "pricing_simulations",
    "pricing_audit_logs",
  ];

  // 1. CREATE TABLE puro (sem IF NOT EXISTS para falhar alto) e todas com prefixo `pricing_`
  assert.equal(
    /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS/i.test(sql),
    false,
    "Migration deve usar CREATE TABLE puro sem IF NOT EXISTS"
  );
  assert.equal(
    /CREATE\s+EXTENSION[\s\S]*?pgcrypto/i.test(sql),
    false,
    "Migration não deve instalar extensão pgcrypto"
  );
  assert.equal(
    /(?:AS|DO)\s+\$(?!\$)/m.test(sql),
    false,
    "Proibido delimitador de um único cifrão (AS $ ou DO $); usar $$ ... $$"
  );

  const createTableMatches = Array.from(
    sql.matchAll(/CREATE\s+TABLE\s+public\.([a-z0-9_]+)/gi)
  ).map((m) => m[1]);
  assert.deepEqual(createTableMatches.sort(), [...expectedTables].sort());

  // 2. Nenhum ALTER TABLE ou DROP TABLE toca tabelas existentes fora de `pricing_*`
  const alterTableTargets = Array.from(
    sql.matchAll(/ALTER\s+TABLE(?:\s+IF\s+EXISTS)?\s+public\.([a-z0-9_]+)/gi)
  ).map((m) => m[1]);
  assert.ok(alterTableTargets.length >= 2);
  for (const tbl of alterTableTargets) {
    assert.ok(
      tbl.startsWith("pricing_"),
      `Proibido alterar tabela fora de pricing_*: encontrou ALTER TABLE em ${tbl}`
    );
  }
  assert.equal(/DROP\s+TABLE/i.test(sql), false, "Migration não pode conter DROP TABLE");

  // 3. RLS × RBAC: `authenticated` tem apenas SELECT; zero escrita direta de `authenticated`
  assert.equal(
    /FOR\s+(?:ALL|INSERT|UPDATE|DELETE)\s+TO\s+authenticated/i.test(sql),
    false,
    "Papel authenticated não pode ter policy de INSERT/UPDATE/DELETE"
  );
  assert.equal(
    /GRANT\s+[^;]*(?:INSERT|UPDATE|DELETE)[^;]*TO\s+[^;]*authenticated/i.test(sql),
    false,
    "Papel authenticated não pode receber GRANT de escrita"
  );

  // 4. FKs compostas de versão atual / simulação, triggers multi-tenant e rollback completo
  assert.ok(sql.includes("ENABLE ROW LEVEL SECURITY"));
  for (const tbl of expectedTables) {
    assert.ok(
      rollbackSql.includes(`DROP TABLE IF EXISTS public.${tbl};`),
      `Rollback deve remover ${tbl}`
    );
  }

  assert.ok(sql.includes("fk_pricing_formulas_current_version"));
  assert.ok(sql.includes("FOREIGN KEY (organization_id, id, current_published_version_id)"));
  assert.ok(sql.includes("fk_pricing_profiles_current_version"));
  assert.ok(
    sql.includes(
      "FOREIGN KEY (organization_id, profile_id, profile_version_id, formula_version_id)"
    )
  );
  assert.ok(sql.includes("trg_pricing_product_costs_same_org_product"));
  assert.ok(sql.includes("trg_pricing_code_links_same_org_product"));
  assert.ok(sql.includes("trg_pricing_simulations_same_org_product"));
  assert.ok(sql.includes("trg_pricing_formula_versions_immutable"));
  assert.ok(sql.includes("trg_pricing_profile_versions_immutable"));
  assert.ok(sql.includes("trg_pricing_audit_logs_immutable"));
  assert.ok(rollbackSql.includes("APAGA PERMANENTEMENTE"));
});

// ============================================================================
// 2. AUTENTICAÇÃO, SEM MIGRATION APLICADA, FEATURE FLAG DESLIGADA E RBAC + AUDITORIA
// ============================================================================

test("Fase 3 Segurança: não autenticado (401), sem migration (503 sem quebrar), flag desligada (403 fail-closed) e RBAC estrito (master_admin vs finance vs read_only)", async () => {
  const db = createSeededMultiTenantDb();

  // 1. Não autenticado => 401 em português
  const unauthRes = await handleGetPricingListings(
    makeJsonReq("/api/pricing/listings", "GET"),
    { db, auth: null }
  );
  assert.equal(unauthRes.status, 401);
  const unauthJson = await unauthRes.json();
  assert.equal(unauthJson.code, "UNAUTHENTICATED");

  // 2. Usuário sem organization_id => 403 fail-closed
  const noOrgRes = await handleGetPricingListings(
    makeJsonReq("/api/pricing/listings", "GET"),
    { db, auth: USERS.noOrgUser }
  );
  assert.equal(noOrgRes.status, 403);

  // 3. Sem migration aplicada (`42P01`) => feature-status retorna schemaReady: false / enabled: false (200),
  //    e demais rotas retornam 503 sem crash!
  db.missingPricingSchema = true;
  const statusNoMig = await handleGetFeatureStatus(
    makeJsonReq("/api/pricing/feature-status", "GET"),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(statusNoMig.status, 200);
  const statusNoMigBody = await statusNoMig.json();
  assert.equal(statusNoMigBody.schemaReady, false);
  assert.equal(statusNoMigBody.enabled, false);

  const listingsNoMig = await handleGetPricingListings(
    makeJsonReq("/api/pricing/listings", "GET"),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(listingsNoMig.status, 503);
  db.missingPricingSchema = false;

  // 4. Migration aplicada, mas feature flag inicia DESLIGADA => todas as APIs bloqueiam com 403 fail-closed!
  const listingsFlagOff = await handleGetPricingListings(
    makeJsonReq("/api/pricing/listings", "GET"),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(listingsFlagOff.status, 403);
  assert.equal((await listingsFlagOff.json()).code, "PRICING_FEATURE_DISABLED");

  const profilesFlagOff = await handleGetProfiles(
    makeJsonReq("/api/pricing/profiles", "GET"),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(profilesFlagOff.status, 403);

  // 5. Papel `finance` e `admin` NÃO podem ligar a feature flag (403 FORBIDDEN_ROLE)
  for (const nonMaster of [USERS.orgAFinance, USERS.orgAAdmin, USERS.orgAReadOnly]) {
    const deniedToggle = await handlePatchFeatureStatus(
      makeJsonReq("/api/pricing/feature-status", "PATCH", { module_enabled: true }),
      { db, auth: nonMaster }
    );
    assert.equal(deniedToggle.status, 403);
  }

  // 6. Somente `master_admin` liga a flag para ORG_A e gera log de auditoria `feature_flag_toggled`
  const enabledRes = await handlePatchFeatureStatus(
    makeJsonReq("/api/pricing/feature-status", "PATCH", { module_enabled: true }),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(enabledRes.status, 200);
  assert.equal((await enabledRes.json()).enabled, true);

  const auditLogs = db.getRows("pricing_audit_logs");
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].action_type, "feature_flag_toggled");
  assert.equal(auditLogs[0].actor_user_id, USERS.orgAMaster.userId);
  assert.equal(auditLogs[0].organization_id, ORG_A);
});

// ============================================================================
// 3. ISOLAMENTO MULTI-ORG (ZERO VAZAMENTO VIA SERVICE_ROLE) & SEED IDEMPOTENTE
// ============================================================================

test("Fase 3 Multi-Tenant: isolamento total entre Org A e Org B sobre service_role e seed idempotente dos 7 perfis", async () => {
  const db = createSeededMultiTenantDb();

  // Ativa flag apenas na Org A
  await handlePatchFeatureStatus(
    makeJsonReq("/api/pricing/feature-status", "PATCH", { module_enabled: true }),
    { db, auth: USERS.orgAMaster }
  );

  // Org B continua com a flag desligada (403)
  const orgBBlocked = await handleGetProfiles(
    makeJsonReq("/api/pricing/profiles", "GET"),
    { db, auth: USERS.orgBMaster }
  );
  assert.equal(orgBBlocked.status, 403);

  // Seed idempotente na Org A: chamar 3 vezes mantém exatamente 7 perfis e 3 fórmulas na Org A
  await handleGetProfiles(makeJsonReq("/api/pricing/profiles", "GET"), {
    db,
    auth: USERS.orgAMaster,
  });
  await handleGetProfiles(makeJsonReq("/api/pricing/profiles", "GET"), {
    db,
    auth: USERS.orgAMaster,
  });
  const profsARes = await handleGetProfiles(
    makeJsonReq("/api/pricing/profiles", "GET"),
    { db, auth: USERS.orgAMaster }
  );
  const profsAData = await profsARes.json();
  assert.equal(profsAData.profiles.length, 7);

  const formulasARes = await handleGetFormulas(
    makeJsonReq("/api/pricing/formulas", "GET"),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal((await formulasARes.json()).formulas.length, 3);

  // Ativa Org B e prova que Org B não enxerga nem consegue referenciar IDs da Org A
  await handlePatchFeatureStatus(
    makeJsonReq("/api/pricing/feature-status", "PATCH", { module_enabled: true }),
    { db, auth: USERS.orgBMaster }
  );

  const listingsARes = await handleGetPricingListings(
    makeJsonReq("/api/pricing/listings", "GET"),
    { db, auth: USERS.orgAMaster }
  );
  const listingsA = (await listingsARes.json()).items;
  assert.ok(listingsA.every((i: any) => i.externalItemId !== "MLB999888"));

  const listingsBRes = await handleGetPricingListings(
    makeJsonReq("/api/pricing/listings", "GET"),
    { db, auth: USERS.orgBMaster }
  );
  const listingsB = (await listingsBRes.json()).items;
  assert.equal(listingsB.length, 1);
  assert.equal(listingsB[0].externalItemId, "MLB999888");

  // Org B tentando salvar custo no produto PROD_A1 (da Org A) via service_role => 404 PRODUCT_NOT_FOUND!
  const crossTenantCostAttempt = await handlePostSkuCosts(
    makeJsonReq("/api/pricing/sku-costs", "POST", {
      target: "product",
      productId: PROD_A1,
      costRs: "1.00",
      ipiPctPoints: "0",
    }),
    { db, auth: USERS.orgBMaster }
  );
  assert.equal(crossTenantCostAttempt.status, 404);

  // Org B tentando publicar ou editar um perfil da Org A => 404 PROFILE_NOT_FOUND!
  const orgAProfileId = profsAData.profiles[0].id;
  const crossTenantProfileAttempt = await handlePatchProfileManage(
    makeJsonReq(`/api/pricing/profiles/${orgAProfileId}`, "PATCH", {
      action: "deactivate",
    }),
    orgAProfileId,
    { db, auth: USERS.orgBMaster }
  );
  assert.equal(crossTenantProfileAttempt.status, 404);
});

// ============================================================================
// 4. IMUTABILIDADE DE VERSÕES PUBLICADAS, FLUXO FINANCE -> MASTER_ADMIN E SNAPSHOTS
// ============================================================================

test("Fase 3 Versionamento Imutável: finance cria rascunho e simula, master_admin publica v2 auditada e simulação salva na v1 permanece intacta", async () => {
  const db = createSeededMultiTenantDb();
  await handlePatchFeatureStatus(
    makeJsonReq("/api/pricing/feature-status", "PATCH", { module_enabled: true }),
    { db, auth: USERS.orgAMaster }
  );

  const profsRes = await handleGetProfiles(
    makeJsonReq("/api/pricing/profiles", "GET"),
    { db, auth: USERS.orgAFinance }
  );
  const profiles = (await profsRes.json()).profiles;
  const revenda = profiles.find((p: any) => p.slug === "nacional_revenda");
  assert.ok(revenda);
  const v1RowId = revenda.publishedProfileVersionRowId;

  // 1. `read_only` PODE simular sem salvar (efêmero), mas NÃO pode gravar simulação nem fixar perfil (403)
  const simPayload = {
    canonicalListingKey: "mercadolivre:1001:MLB555002:root",
    platform: "mercadolivre",
    sellerId: "1001",
    externalItemId: "MLB555002",
    internalProductId: PROD_A1,
    profileId: revenda.id,
    mode: "price_to_margin",
    priceRs: "164.90",
    costRs: "58.24",
    ipiPctPoints: "0",
    marketplace: {
      commissionPctPoints: "11.5",
      fixedFeeRs: "0",
      sellerShippingRs: "20.45",
    },
    saveSnapshot: true,
    persistSelectedProfileOnListing: true,
  };

  const roEphemeralOk = await handlePostPricingSimulation(
    makeJsonReq("/api/pricing/listings", "POST", {
      ...simPayload,
      saveSnapshot: false,
      persistSelectedProfileOnListing: false,
    }),
    { db, auth: USERS.orgAReadOnly }
  );
  assert.equal(roEphemeralOk.status, 200);
  const roEphemeralJson = await roEphemeralOk.json();
  assert.equal(roEphemeralJson.savedSimulationId, null);
  assert.equal(roEphemeralJson.result.marginRs, "38.15");
  assert.equal(db.getRows("pricing_simulations").length, 0);

  const roDenied = await handlePostPricingSimulation(
    makeJsonReq("/api/pricing/listings", "POST", simPayload),
    { db, auth: USERS.orgAReadOnly }
  );
  assert.equal(roDenied.status, 403);

  // Tentativa de simular referenciando internalProductId da Org B na Org A => 404 PRODUCT_NOT_FOUND
  const crossOrgProdSim = await handlePostPricingSimulation(
    makeJsonReq("/api/pricing/listings", "POST", {
      ...simPayload,
      internalProductId: PROD_B1,
      saveSnapshot: false,
      persistSelectedProfileOnListing: false,
    }),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(crossOrgProdSim.status, 404);

  // 2. `finance` executa e salva a simulação na v1 => Margem R$ 38,15 (45,06%)
  const simV1Res = await handlePostPricingSimulation(
    makeJsonReq("/api/pricing/listings", "POST", simPayload),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(simV1Res.status, 200);
  const simV1Json = await simV1Res.json();
  assert.ok(simV1Json.savedSimulationId);
  assert.equal(simV1Json.result.marginRs, "38.15");
  assert.equal(simV1Json.result.marginPctOnNetRevenue, "45.06");

  // 3. Tentativa direta de editar uma linha `published` no banco falha pela regra de imutabilidade!
  const illegalUpdate = await db
    .from("pricing_profile_versions")
    .update({ cost_type: "liquido" })
    .eq("id", v1RowId);
  assert.ok(illegalUpdate.error !== null, "Trigger de imutabilidade deve bloquear UPDATE em versão publicada");

  // 4. `finance` edita parâmetros de `Nacional Revenda` (Difal 10% -> 18%) gerando RASCUNHO v2
  const draftV2Res = await handlePutProfileDraft(
    makeJsonReq(`/api/pricing/profiles/${revenda.id}`, "PUT", {
      name: revenda.name,
      description: revenda.description,
      family: "ttd_478",
      costType: "compra_antes_dos_creditos",
      ipiType: "entrada",
      parameters: {
        ...revenda.publishedDefinition.parameters,
        difalMedia: "0.18",
      },
      changeNotes: "Ajuste de Difal média proposto pelo financeiro",
    }),
    revenda.id,
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(draftV2Res.status, 200);
  const draftV2Body = await draftV2Res.json();
  assert.equal(draftV2Body.versionNumber, 2);

  // 5. `finance` tenta publicar a v2 => 403 FORBIDDEN_ROLE!
  const finPubDenied = await handlePatchProfileManage(
    makeJsonReq(`/api/pricing/profiles/${revenda.id}`, "PATCH", {
      action: "publish_draft",
    }),
    revenda.id,
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(finPubDenied.status, 403);

  // 6. `master_admin` sem `previewConfirmed: true` é bloqueado (400 PREVIEW_CONFIRMATION_REQUIRED);
  //    com `previewConfirmed: true`, executa preview comparativo, publica v2 e grava auditoria
  const masterPubNoPreview = await handlePatchProfileManage(
    makeJsonReq(`/api/pricing/profiles/${revenda.id}`, "PATCH", {
      action: "publish_draft",
    }),
    revenda.id,
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(masterPubNoPreview.status, 400);
  assert.equal((await masterPubNoPreview.json()).code, "PREVIEW_CONFIRMATION_REQUIRED");

  const masterPubOk = await handlePatchProfileManage(
    makeJsonReq(`/api/pricing/profiles/${revenda.id}`, "PATCH", {
      action: "publish_draft",
      previewConfirmed: true,
    }),
    revenda.id,
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(masterPubOk.status, 200);
  const masterPubJson = await masterPubOk.json();
  assert.equal(masterPubJson.versionNumber, 2);
  assert.equal(masterPubJson.preview.comparisons.length, 7);

  // Publicação direta na criação (POST /profiles e POST /formulas com publishImmediately: true)
  // exige exatamente o mesmo previewConfirmed: true e grava validation_preview_snapshot
  const directProfNoPreview = await handlePostProfile(
    makeJsonReq("/api/pricing/profiles", "POST", {
      name: "Perfil Direto Sem Preview",
      family: "ttd_478",
      costType: "compra_antes_dos_creditos",
      ipiType: "entrada",
      parameters: revenda.publishedDefinition.parameters,
      publishImmediately: true,
    }),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(directProfNoPreview.status, 400);
  assert.equal((await directProfNoPreview.json()).code, "PREVIEW_CONFIRMATION_REQUIRED");

  const directProfWithPreview = await handlePostProfile(
    makeJsonReq("/api/pricing/profiles", "POST", {
      name: "Perfil Direto Com Preview",
      family: "ttd_478",
      costType: "compra_antes_dos_creditos",
      ipiType: "entrada",
      parameters: revenda.publishedDefinition.parameters,
      publishImmediately: true,
      previewConfirmed: true,
    }),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(directProfWithPreview.status, 201);
  assert.equal((await directProfWithPreview.json()).preview.comparisons.length, 7);

  // 7. Consulta simulação histórica salva e comprova que continua apontando para `v1RowId` com snapshot intacto!
  const histRes = await handleGetSavedSimulations(
    makeJsonReq(
      "/api/pricing/simulations?canonicalListingKey=mercadolivre:1001:MLB555002:root",
      "GET"
    ),
    { db, auth: USERS.orgAFinance }
  );
  const histSim = (await histRes.json()).simulations[0];
  assert.equal(histSim.profile_version_id, v1RowId);
  assert.equal(histSim.margin_rs, "38.15");
  assert.equal(histSim.margin_pct_on_net_revenue, "45.06");
  assert.equal(histSim.profile_version_snapshot.versionNumber, 1);

  // 8. Pré-visualização e publicação de fórmula customizada com auditoria
  const formsRes = await handleGetFormulas(
    makeJsonReq("/api/pricing/formulas", "GET"),
    { db, auth: USERS.orgAFinance }
  );
  const ttdFormula = (await formsRes.json()).formulas.find(
    (f: any) => f.slug === "ttd_478_padrao"
  );

  const previewRes = await handlePostFormulaPreview(
    makeJsonReq("/api/pricing/formulas/preview", "POST", {
      previousFormulaVersionId: ttdFormula.currentPublishedVersionId,
      steps: ttdFormula.publishedDefinition.steps,
      outputs: ttdFormula.publishedDefinition.outputs,
    }),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(previewRes.status, 200);
  assert.equal((await previewRes.json()).comparisons.length, 7);

  const newFormDraftRes = await handlePostFormulaDraft(
    makeJsonReq("/api/pricing/formulas", "POST", {
      name: "Fórmula TTD Custom",
      familyHint: "ttd_478",
      steps: ttdFormula.publishedDefinition.steps,
      outputs: ttdFormula.publishedDefinition.outputs,
    }),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(newFormDraftRes.status, 201);
  const newFormId = (await newFormDraftRes.json()).formulaId;

  const finFormulaPubDenied = await handlePatchFormulaManage(
    makeJsonReq(`/api/pricing/formulas/${newFormId}`, "PATCH", {
      action: "publish_draft",
    }),
    newFormId,
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(finFormulaPubDenied.status, 403);

  const masterFormulaPubNoPreview = await handlePatchFormulaManage(
    makeJsonReq(`/api/pricing/formulas/${newFormId}`, "PATCH", {
      action: "publish_draft",
    }),
    newFormId,
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(masterFormulaPubNoPreview.status, 400);

  const masterFormulaPubOk = await handlePatchFormulaManage(
    makeJsonReq(`/api/pricing/formulas/${newFormId}`, "PATCH", {
      action: "publish_draft",
      previewConfirmed: true,
    }),
    newFormId,
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(masterFormulaPubOk.status, 200);

  const directFormulaNoPreview = await handlePostFormulaDraft(
    makeJsonReq("/api/pricing/formulas", "POST", {
      name: "Fórmula Direta Sem Preview",
      familyHint: "ttd_478",
      steps: ttdFormula.publishedDefinition.steps,
      outputs: ttdFormula.publishedDefinition.outputs,
      publishImmediately: true,
    }),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(directFormulaNoPreview.status, 400);
  assert.equal((await directFormulaNoPreview.json()).code, "PREVIEW_CONFIRMATION_REQUIRED");

  const directFormulaOk = await handlePostFormulaDraft(
    makeJsonReq("/api/pricing/formulas", "POST", {
      name: "Fórmula Direta Com Preview",
      familyHint: "ttd_478",
      steps: ttdFormula.publishedDefinition.steps,
      outputs: ttdFormula.publishedDefinition.outputs,
      publishImmediately: true,
      previewConfirmed: true,
    }),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(directFormulaOk.status, 201);
  assert.equal((await directFormulaOk.json()).preview.comparisons.length, 7);
});

// ============================================================================
// 5. DEDUPLICAÇÃO ML, PROMOÇÃO PADRÃO, VARIAÇÃO SHOPEE PENDENTE, PAGINAÇÃO E COTAÇÃO ML GET
// ============================================================================

test("Fase 3 Listagem & Cotação ML: deduplica ml_sale_options vs my_listings, usa preço promo, rotula regra Shopee + média histórica, pagina no servidor e cota ML somente via GET com cache", async () => {
  const db = createSeededMultiTenantDb();
  await handlePatchFeatureStatus(
    makeJsonReq("/api/pricing/feature-status", "PATCH", { module_enabled: true }),
    { db, auth: USERS.orgAMaster }
  );

  // Org A tem 2 MLBs em `ml_sale_options` (MLB555001 + MLB555002), 1 espelho duplicado MLB555001 em `my_listings`
  // e 1 item Shopee pai-apenas (`2001.777001`) => total deduplicado DEVE ser 3 (não 4)!
  const page1Res = await handleGetPricingListings(
    makeJsonReq("/api/pricing/listings?page=1&pageSize=2", "GET"),
    { db, auth: USERS.orgAMaster }
  );
  assert.equal(page1Res.status, 200);
  const page1 = await page1Res.json();
  assert.equal(page1.pagination.totalItems, 3);
  assert.equal(page1.pagination.totalPages, 2);
  assert.equal(page1.items.length, 2);

  const mlPromoRow = page1.items.find((r: any) => r.externalItemId === "MLB555001");
  assert.ok(mlPromoRow);
  assert.equal(mlPromoRow.title, "Transformador 2000VA Clássico Promo"); // Veio de ml_sale_options, não do espelho!
  assert.equal(mlPromoRow.selectedPriceRs, "59.90");
  assert.equal(mlPromoRow.baseFullPriceRs, "89.90");
  assert.equal(mlPromoRow.hasActivePromotion, true);
  assert.equal(mlPromoRow.marketplaceInputs.fixedFeeRs, "6.00");
  assert.equal(mlPromoRow.marketplaceInputs.fixedFeeOrigin, "ml_derived_estimate");

  const page2Res = await handleGetPricingListings(
    makeJsonReq("/api/pricing/listings?page=2&pageSize=2", "GET"),
    { db, auth: USERS.orgAMaster }
  );
  const page2 = await page2Res.json();
  assert.equal(page2.items.length, 1);
  const shopeeRow = page2.items[0];
  assert.equal(shopeeRow.platform, "shopee");
  assert.equal(shopeeRow.variationPendingSync, true);
  assert.equal(shopeeRow.marketplaceInputs.commissionPctPoints, "20.00");
  assert.equal(shopeeRow.marketplaceInputs.fixedFeeRs, "4.00");
  assert.equal(shopeeRow.marketplaceInputs.commissionOrigin, "shopee_store_rule");
  assert.equal(shopeeRow.shopeeHistoricalReference.avgCommissionPctPoints, "14.50");

  // Cotação ML Read-Only: spy prova que APENAS método HTTP GET é utilizado + cache na 2ª chamada
  const httpCalls: Array<{ url: string; method: string }> = [];
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method || "GET").toUpperCase();
    assert.equal(method, "GET", "Proibido método diferente de GET na API do Mercado Livre!");
    const urlStr = String(input);
    httpCalls.push({ url: urlStr, method });

    if (urlStr.includes("/listing_prices")) {
      return new Response(
        JSON.stringify([
          {
            sale_fee_amount: 19.8,
            sale_fee_details: { percentage_fee: 11.5, fixed_fee: 0 },
          },
        ]),
        { status: 200 }
      );
    }
    if (urlStr.includes("/shipping_options/free")) {
      return new Response(
        JSON.stringify({ coverage: { all_country: { list_cost: 20.45 } } }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({ id: "MLB555001", seller_id: "1001", category_id: "MLB1234" }),
      { status: 200 }
    );
  }) as typeof fetch;

  resetMlQuoteRateLimiterForTests();

  // Tentativa de cotar sellerId de outra organização (9009 da Org B) => 403 SELLER_NOT_IN_ORGANIZATION (zero fetch externo)
  const crossSellerQuoteRes = await handleGetMlReadOnlyQuote(
    makeJsonReq(
      "/api/pricing/ml-quote?canonicalListingKey=mercadolivre:9009:MLB999888:root&sellerId=9009&externalItemId=MLB999888&simulatedPriceRs=120.00",
      "GET"
    ),
    {
      db,
      auth: USERS.orgAFinance,
      resolveMlToken: async () => "fake-ml-oauth-token",
      fetchFn: fakeFetch,
    }
  );
  assert.equal(crossSellerQuoteRes.status, 403);
  assert.equal((await crossSellerQuoteRes.json()).code, "SELLER_NOT_IN_ORGANIZATION");
  assert.equal(httpCalls.length, 0);

  // Tentativa de cotar MLB que não pertence à organização => 404 LISTING_NOT_IN_ORGANIZATION (zero fetch externo)
  const unknownItemQuoteRes = await handleGetMlReadOnlyQuote(
    makeJsonReq(
      "/api/pricing/ml-quote?canonicalListingKey=mercadolivre:1001:MLB000777:root&sellerId=1001&externalItemId=MLB000777&simulatedPriceRs=120.00",
      "GET"
    ),
    {
      db,
      auth: USERS.orgAFinance,
      resolveMlToken: async () => "fake-ml-oauth-token",
      fetchFn: fakeFetch,
    }
  );
  assert.equal(unknownItemQuoteRes.status, 404);
  assert.equal((await unknownItemQuoteRes.json()).code, "LISTING_NOT_IN_ORGANIZATION");
  assert.equal(httpCalls.length, 0);

  // `read_only` pode cotar item válido da organização, mas NÃO persiste escrita de cache em `pricing_listing_overrides`
  const roQuoteRes = await handleGetMlReadOnlyQuote(
    makeJsonReq(
      "/api/pricing/ml-quote?canonicalListingKey=mercadolivre:1001:MLB555002:root&sellerId=1001&externalItemId=MLB555002&simulatedPriceRs=180.00&listingType=premium",
      "GET"
    ),
    {
      db,
      auth: USERS.orgAReadOnly,
      resolveMlToken: async () => "fake-ml-oauth-token",
      fetchFn: fakeFetch,
      mlQuoteRateLimitMaxPerUser: 1,
    }
  );
  assert.equal(roQuoteRes.status, 200);
  const roQuoteBody = (await roQuoteRes.json()).quote;
  assert.equal(roQuoteBody.cachePersisted, false);
  assert.equal(db.getRows("pricing_listing_overrides").length, 0);

  // Exceder rate limit por usuário retorna 429 ML_QUOTE_RATE_LIMITED
  const roRateLimited = await handleGetMlReadOnlyQuote(
    makeJsonReq(
      "/api/pricing/ml-quote?canonicalListingKey=mercadolivre:1001:MLB555002:root&sellerId=1001&externalItemId=MLB555002&simulatedPriceRs=195.00&listingType=premium",
      "GET"
    ),
    {
      db,
      auth: USERS.orgAReadOnly,
      resolveMlToken: async () => "fake-ml-oauth-token",
      fetchFn: fakeFetch,
      mlQuoteRateLimitMaxPerUser: 1,
    }
  );
  assert.equal(roRateLimited.status, 429);
  assert.equal((await roRateLimited.json()).code, "ML_QUOTE_RATE_LIMITED");
  httpCalls.length = 0;

  const quoteUrl =
    "/api/pricing/ml-quote?canonicalListingKey=mercadolivre:1001:MLB555001:root&sellerId=1001&externalItemId=MLB555001&simulatedPriceRs=172.17&listingType=classic";

  const q1Res = await handleGetMlReadOnlyQuote(makeJsonReq(quoteUrl, "GET"), {
    db,
    auth: USERS.orgAFinance,
    resolveMlToken: async () => "fake-ml-oauth-token",
    fetchFn: fakeFetch,
  });
  assert.equal(q1Res.status, 200);
  const q1 = (await q1Res.json()).quote;
  assert.equal(q1.fromCache, false);
  assert.equal(q1.cachePersisted, true);
  assert.equal(q1.origin, "ml_live_quote_readonly");
  assert.equal(q1.sellerShippingRs, "20.45");
  const callsAfterFirst = httpCalls.length;
  assert.ok(callsAfterFirst >= 2);

  // 2ª chamada idêntica deve responder do cache sem disparar novas requisições externas
  const q2Res = await handleGetMlReadOnlyQuote(makeJsonReq(quoteUrl, "GET"), {
    db,
    auth: USERS.orgAFinance,
    resolveMlToken: async () => "fake-ml-oauth-token",
    fetchFn: fakeFetch,
  });
  const q2 = (await q2Res.json()).quote;
  assert.equal(q2.fromCache, true);
  assert.equal(httpCalls.length, callsAfterFirst);

  // Anúncio ME2 abaixo de R$ 79 (ex.: R$ 20,32 com free_shipping=false e free_shipping_by_meli=true) deve cotar list_cost real (R$ 6,85) e comissão em % + R$ (11,50% / R$ 2,34)
  const sub79Fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method || "GET").toUpperCase();
    assert.equal(method, "GET");
    const urlStr = String(input);
    if (urlStr.includes("/listing_prices")) {
      return new Response(
        JSON.stringify({
          sale_fee_amount: 2.34,
          sale_fee_details: { percentage_fee: 11.5, fixed_fee: 0 },
        }),
        { status: 200 }
      );
    }
    if (urlStr.includes("/shipping_options/free")) {
      assert.ok(urlStr.includes("item_price=20.32"));
      return new Response(
        JSON.stringify({
          coverage: {
            all_country: { list_cost: 6.85, free_shipping_by_meli: true, billable_weight: 168 },
          },
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        id: "MLB555001",
        seller_id: "1001",
        category_id: "MLB194301",
        condition: "new",
        shipping: { mode: "me2", free_shipping: false, logistic_type: "cross_docking" },
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const sub79Res = await handleGetMlReadOnlyQuote(
    makeJsonReq(
      "/api/pricing/ml-quote?canonicalListingKey=mercadolivre:1001:MLB555001:root&sellerId=1001&externalItemId=MLB555001&simulatedPriceRs=20.32&listingType=classic&freeShipping=false",
      "GET"
    ),
    {
      db,
      auth: USERS.orgAFinance,
      resolveMlToken: async () => "fake-ml-oauth-token",
      fetchFn: sub79Fetch,
    }
  );
  assert.equal(sub79Res.status, 200);
  const sub79Quote = (await sub79Res.json()).quote;
  assert.equal(sub79Quote.commissionPctPoints, "11.50");
  assert.equal(sub79Quote.commissionAmountRs, "2.34");
  assert.equal(sub79Quote.fixedFeeRs, "0.00");
  assert.equal(sub79Quote.sellerShippingRs, "6.85");

  // Anúncio fora do Mercado Envios (mode="not_specified" e free_shipping=false) não cobra list_cost do ME2
  const nonMe2Fetch = (async (input: RequestInfo | URL) => {
    const urlStr = String(input);
    if (urlStr.includes("/listing_prices")) {
      return new Response(
        JSON.stringify({
          sale_fee_amount: 62.49,
          sale_fee_details: { percentage_fee: 11.5, fixed_fee: 0 },
        }),
        { status: 200 }
      );
    }
    if (urlStr.includes("/shipping_options/free")) {
      assert.fail("Anúncio not_specified sem frete grátis não deve consultar shipping_options/free");
    }
    return new Response(
      JSON.stringify({
        id: "MLB555001",
        seller_id: "1001",
        category_id: "MLB194301",
        condition: "new",
        shipping: { mode: "not_specified", free_shipping: false, logistic_type: "not_specified" },
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const nonMe2Res = await handleGetMlReadOnlyQuote(
    makeJsonReq(
      "/api/pricing/ml-quote?canonicalListingKey=mercadolivre:1001:MLB555001:root&sellerId=1001&externalItemId=MLB555001&simulatedPriceRs=543.40&listingType=classic&freeShipping=false",
      "GET"
    ),
    {
      db,
      auth: USERS.orgAFinance,
      resolveMlToken: async () => "fake-ml-oauth-token",
      fetchFn: nonMe2Fetch,
    }
  );
  assert.equal(nonMe2Res.status, 200);
  const nonMe2Quote = (await nonMe2Res.json()).quote;
  assert.equal(nonMe2Quote.sellerShippingRs, "0.00");
  assert.equal(nonMe2Quote.commissionAmountRs, "62.49");
});

// ============================================================================
// 6. DE-PARA (SUGESTÕES NUNCA AUTO-CONFIRMADAS, PREVIEW/CONFLITOS/LIMITES) E PROTHEUS STAGING
// ============================================================================

test("Fase 3 De-Para & Protheus: sugestões nunca nascem confirmadas, planilha exige preview/detecta conflitos/limites e valor manual nunca é sobrescrito pelo Protheus", async () => {
  const db = createSeededMultiTenantDb();
  await handlePatchFeatureStatus(
    makeJsonReq("/api/pricing/feature-status", "PATCH", { module_enabled: true }),
    { db, auth: USERS.orgAMaster }
  );

  // 1. Sugestões automáticas por SKU exato nascem SEMPRE como `suggested` (0 links confirmados no banco)
  const linksWorkspaceRes = await handleGetCodeLinks(
    makeJsonReq("/api/pricing/code-links", "GET"),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(linksWorkspaceRes.status, 200);
  const ws = await linksWorkspaceRes.json();
  assert.equal(ws.links.length, 0, "Nenhuma sugestão pode ser gravada/confirmada automaticamente");
  assert.ok(ws.suggestions.length >= 2);
  assert.ok(ws.suggestions.every((s: any) => s.linkStatus === "suggested"));

  // 2. Confirma manualmente um vínculo Protheus para PROD_A1 (`PRT-001`)
  const confirmRes = await handlePostCodeLinkAction(
    makeJsonReq("/api/pricing/code-links", "POST", {
      action: "confirm",
      internalProductId: PROD_A1,
      externalSystem: "protheus",
      externalCode: "PRT-001",
    }),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(confirmRes.status, 200);

  // 3. Importação por planilha com conflito (`PRT-001` apontando para `SKU-PAINEL-02` em vez de `SKU-REVENDA-01`)
  const conflictingCsv = [
    "sku_interno;codigo_protheus;sku_ml",
    "SKU-PAINEL-02;PRT-001;SKU-PAINEL-02",
  ].join("\n");

  const previewConflictRes = await handlePostCodeLinksImport(
    makeJsonReq("/api/pricing/code-links/import", "POST", {
      fileName: "conflito.csv",
      mode: "preview",
      contentBase64: Buffer.from(conflictingCsv, "utf8").toString("base64"),
    }),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(previewConflictRes.status, 200);
  const prevJson = await previewConflictRes.json();
  assert.equal(prevJson.preview.conflictCount, 1);

  // Tentar `commit` com conflito deve bloquear com 409 IMPORT_HAS_CONFLICTS!
  const commitConflictRes = await handlePostCodeLinksImport(
    makeJsonReq("/api/pricing/code-links/import", "POST", {
      fileName: "conflito.csv",
      mode: "commit",
      contentBase64: Buffer.from(conflictingCsv, "utf8").toString("base64"),
    }),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(commitConflictRes.status, 409);

  // 4. Limite de linhas (> 2.000 linhas) bloqueado com erro claro em português
  const hugeCsvLines = ["sku_interno;codigo_protheus"];
  for (let i = 0; i < 2005; i++) {
    hugeCsvLines.push(`SKU-REVENDA-01;PRT-${i}`);
  }
  const hugeRes = await handlePostCodeLinksImport(
    makeJsonReq("/api/pricing/code-links/import", "POST", {
      fileName: "muito-grande.csv",
      mode: "preview",
      contentBase64: Buffer.from(hugeCsvLines.join("\n"), "utf8").toString("base64"),
    }),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(hugeRes.status, 400);
  const hugeJson = await hugeRes.json();
  assert.equal(hugeJson.code, "IMPORT_TOO_MANY_ROWS");
  assert.ok(hugeJson.error.includes("2000"));

  // 5. Planilha limpa em `commit` grava vínculos confirmados e audita
  const cleanCsv = [
    "sku_interno;codigo_protheus;sku_shopee;seller_id",
    "SKU-PAINEL-02;PRT-002;SKU-PAINEL-02;2001",
  ].join("\n");
  const cleanCommitRes = await handlePostCodeLinksImport(
    makeJsonReq("/api/pricing/code-links/import", "POST", {
      fileName: "limpo.csv",
      mode: "commit",
      contentBase64: Buffer.from(cleanCsv, "utf8").toString("base64"),
    }),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(cleanCommitRes.status, 200);
  assert.equal((await cleanCommitRes.json()).committedCount, 2);

  // 6. Validação Zod em português (preço negativo) e staging Protheus sem sobrescrever manual
  const badInputRes = await handlePostSkuCosts(
    makeJsonReq("/api/pricing/sku-costs", "POST", {
      target: "product",
      productId: PROD_A1,
      costRs: "-10",
    }),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(badInputRes.status, 400);
  assert.equal((await badInputRes.json()).code, "VALIDATION_ERROR");

  const staged = reconcileIncomingProtheusValues(
    {
      cost_amount: "58.24",
      cost_source: "manual",
      cost_updated_at: "2026-12-23T15:00:00.000Z",
      ipi_pct_points: "0",
      ipi_source: "manual",
      ipi_updated_at: "2026-12-23T15:00:00.000Z",
    },
    {
      protheusCode: "PRT-001",
      costAmountRs: "64.90",
      ipiPctPoints: "5.00",
      syncedAtIso: "2026-12-23T20:00:00.000Z",
    }
  );
  assert.equal(staged.cost_amount, "58.2400");
  assert.equal(staged.cost_source, "manual");
  assert.equal(staged.pending_protheus_cost, "64.9000");
  assert.equal(staged.has_protheus_divergence, true);
});

// ============================================================================
// 7. FASE 3.1 — CONSISTÊNCIA MULTI-TENANT CRUZADA EM DE-PARA, CUSTOS E PERMISSÕES
// ============================================================================

test("Fase 3.1 Hardening: bloqueia vínculo De-Para cruzado entre organizações, expõe canSimulate vs canSaveSimulation para read_only e impede atalho de publicação sem preview", async () => {
  const db = createSeededMultiTenantDb();
  await handlePatchFeatureStatus(
    makeJsonReq("/api/pricing/feature-status", "PATCH", { module_enabled: true }),
    { db, auth: USERS.orgAMaster }
  );

  // 1. Permissões retornadas para `read_only`: canSimulate = true (efêmero), canSaveSimulation = false
  const roStatusRes = await handleGetFeatureStatus(
    makeJsonReq("/api/pricing/feature-status", "GET"),
    { db, auth: USERS.orgAReadOnly }
  );
  assert.equal(roStatusRes.status, 200);
  const roStatus = await roStatusRes.json();
  assert.equal(roStatus.permissions.canRead, true);
  assert.equal(roStatus.permissions.canSimulate, true);
  assert.equal(roStatus.permissions.canSaveSimulation, false);
  assert.equal(roStatus.permissions.canDraft, false);
  assert.equal(roStatus.permissions.canPublish, false);
  assert.equal(roStatus.permissions.canToggleFlag, false);

  // 2. Org A tentando confirmar vínculo De-Para apontando para internalProductId da Org B (`PROD_B1`) => 404
  const crossOrgLinkRes = await handlePostCodeLinkAction(
    makeJsonReq("/api/pricing/code-links", "POST", {
      action: "confirm",
      internalProductId: PROD_B1,
      externalSystem: "protheus",
      externalCode: "PRT-CROSS-999",
    }),
    { db, auth: USERS.orgAFinance }
  );
  assert.equal(crossOrgLinkRes.status, 404);
  assert.equal((await crossOrgLinkRes.json()).code, "PRODUCT_NOT_FOUND");
});
