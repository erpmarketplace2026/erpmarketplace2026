import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { parseSpreadsheetBuffer } from "@/lib/shopee/spreadsheet-parser";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ROWS = 2000;

function normalizeHeader(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function normalizeLookupText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function parsePtBrNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const cleaned = String(raw)
    .replace(/R\$/gi, "")
    .replace(/%/g, "")
    .replace(/\s+/g, "")
    .trim();
  if (!cleaned) return null;
  // Se contém vírgula e ponto (ex: 1.234,56), remove separador de milhar
  const normalized =
    cleaned.includes(",") && cleaned.includes(".")
      ? cleaned.replace(/\./g, "").replace(",", ".")
      : cleaned.replace(",", ".");
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function parseVerifiedDateIso(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const numVal = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (Number.isFinite(numVal) && numVal > 20000 && numVal < 90000 && /^\d+(\.\d+)?$/.test(String(raw).trim())) {
    // Serial de data do Excel (base 1899-12-30)
    const utcMs = Date.UTC(1899, 11, 30) + Math.floor(numVal) * 86400000;
    const d = new Date(utcMs);
    if (!Number.isNaN(d.getTime())) {
      return `${d.toISOString().slice(0, 10)}T12:00:00.000Z`;
    }
  }
  const str = String(raw).trim();
  const brMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (brMatch) {
    const dd = brMatch[1].padStart(2, "0");
    const mm = brMatch[2].padStart(2, "0");
    const yyyy = brMatch[3];
    return `${yyyy}-${mm}-${dd}T12:00:00.000Z`;
  }
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}T12:00:00.000Z`;
  }
  return null;
}

interface ParsedImportRow {
  rowNumber: number;
  protheusCode: string;
  name: string;
  costRs: number | null;
  ipiPct: number;
  profileInput: string;
  matchedProfileId: string | null;
  matchedProfileName: string | null;
  verifiedDateIso: string | null;
  category: string | null;
  action: "create" | "update" | "invalid";
  existingProductId: string | null;
  message: string;
}

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }
  if (!ctx.organizationId) {
    return NextResponse.json(
      { success: false, error: "Organização não identificada para importação." },
      { status: 400 }
    );
  }

  try {
    const form = await request.formData();
    const file = form.get("file");
    const mode = String(form.get("mode") || "preview").toLowerCase() === "commit"
      ? "commit"
      : "preview";

    if (!file || typeof (file as Blob).arrayBuffer !== "function") {
      return NextResponse.json(
        { success: false, error: "Selecione um arquivo .xlsx ou .csv para importar." },
        { status: 400 }
      );
    }

    const ab = await (file as Blob).arrayBuffer();
    if (ab.byteLength > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { success: false, error: "O arquivo excede o limite máximo de 5 MB." },
        { status: 400 }
      );
    }

    const fileName = (file as File).name || "produtos.csv";
    const parsedSheet = parseSpreadsheetBuffer(Buffer.from(ab), fileName);
    const rawRows = parsedSheet.rows;
    if (rawRows.length === 0) {
      return NextResponse.json(
        { success: false, error: "Nenhuma linha de dados encontrada na planilha." },
        { status: 400 }
      );
    }
    if (rawRows.length > MAX_IMPORT_ROWS) {
      return NextResponse.json(
        {
          success: false,
          error: `Limite máximo de ${MAX_IMPORT_ROWS} linhas por importação excedido (${rawRows.length}).`,
        },
        { status: 400 }
      );
    }

    const admin = createSupabaseAdminClient();
    const [{ data: existingProducts }, { data: existingProtheusLinks }, { data: profiles }] =
      await Promise.all([
        admin
          .from("erp_products")
          .select("id, code, sku, name")
          .eq("organization_id", ctx.organizationId),
        admin
          .from("pricing_code_links")
          .select("internal_product_id, external_code")
          .eq("organization_id", ctx.organizationId)
          .eq("external_system", "protheus"),
        admin
          .from("pricing_profiles")
          .select("id, name, slug")
          .eq("organization_id", ctx.organizationId)
          .eq("is_active", true),
      ]);

    const productIdByCode = new Map<string, string>();
    for (const p of existingProducts ?? []) {
      if (p.code) productIdByCode.set(String(p.code).trim().toUpperCase(), String(p.id));
      if (p.sku) productIdByCode.set(String(p.sku).trim().toUpperCase(), String(p.id));
    }
    for (const l of existingProtheusLinks ?? []) {
      if (l.external_code && l.internal_product_id) {
        productIdByCode.set(
          String(l.external_code).trim().toUpperCase(),
          String(l.internal_product_id)
        );
      }
    }

    const profileList = (profiles ?? []).map((pr: any) => ({
      id: String(pr.id),
      name: String(pr.name),
      normName: normalizeLookupText(String(pr.name)),
      normSlug: normalizeLookupText(String(pr.slug)),
    }));

    const pickCol = (row: Record<string, unknown>, aliases: string[]): unknown => {
      for (const [k, v] of Object.entries(row)) {
        const nk = normalizeHeader(k);
        if (aliases.includes(nk)) return v;
      }
      return "";
    };

    const parsedItems: ParsedImportRow[] = [];

    for (let i = 0; i < rawRows.length; i++) {
      const row = rawRows[i];
      const rowNumber = i + 2;

      const rawCode = String(
        pickCol(row, ["codigo_protheus", "protheus", "cod_protheus", "codigo", "sku"])
      )
        .trim()
        .toUpperCase();
      const rawName = String(
        pickCol(row, ["nome_produto", "nome", "produto", "descricao", "titulo"])
      ).trim();
      const costVal = parsePtBrNumber(
        pickCol(row, ["custo", "custo_unitario", "valor_custo", "custo_rs"])
      );
      const rawIpi = parsePtBrNumber(
        pickCol(row, ["ipi", "ipi_pct", "aliquota_ipi", "ipi_percentual"])
      );
      // Planilha Excel às vezes armazena 3,25% como 0.0325 se formatada como porcentagem
      const ipiPct =
        rawIpi === null ? 0 : rawIpi > 0 && rawIpi < 1 && String(pickCol(row, ["ipi", "ipi_pct", "aliquota_ipi"])).indexOf("%") === -1 ? Number((rawIpi * 100).toFixed(4)) : rawIpi;

      const profileInput = String(
        pickCol(row, [
          "perfil_precificacao",
          "categoria_precificacao",
          "familia_precificacao",
          "perfil",
          "familia",
        ])
      ).trim();
      const verifiedDateIso = parseVerifiedDateIso(
        pickCol(row, ["data_conferida", "data_conferencia", "data", "conferido_em"])
      );
      const category =
        String(pickCol(row, ["categoria", "tipo_produto", "grupo"])).trim() || null;

      if (!rawCode || !rawName) {
        parsedItems.push({
          rowNumber,
          protheusCode: rawCode,
          name: rawName,
          costRs: costVal,
          ipiPct,
          profileInput,
          matchedProfileId: null,
          matchedProfileName: null,
          verifiedDateIso,
          category,
          action: "invalid",
          existingProductId: null,
          message: "Informe Código Protheus e Nome do Produto.",
        });
        continue;
      }

      if (costVal === null || costVal < 0) {
        parsedItems.push({
          rowNumber,
          protheusCode: rawCode,
          name: rawName,
          costRs: null,
          ipiPct,
          profileInput,
          matchedProfileId: null,
          matchedProfileName: null,
          verifiedDateIso,
          category,
          action: "invalid",
          existingProductId: null,
          message: "Custo inválido ou ausente.",
        });
        continue;
      }

      const normProf = normalizeLookupText(profileInput);
      const matchedProfile = normProf
        ? profileList.find(
            (p) =>
              p.normName === normProf ||
              p.normSlug === normProf ||
              p.normName.includes(normProf) ||
              normProf.includes(p.normName)
          ) ?? null
        : null;

      const existingProductId = productIdByCode.get(rawCode) ?? null;

      parsedItems.push({
        rowNumber,
        protheusCode: rawCode,
        name: rawName,
        costRs: Number(costVal.toFixed(2)),
        ipiPct: Number(Math.max(0, Math.min(100, ipiPct)).toFixed(2)),
        profileInput,
        matchedProfileId: matchedProfile?.id ?? null,
        matchedProfileName: matchedProfile?.name ?? null,
        verifiedDateIso,
        category,
        action: existingProductId ? "update" : "create",
        existingProductId,
        message: existingProductId
          ? "Atualizará produto existente (custo, IPI, perfil e data)."
          : "Criará novo produto no cadastro ERP.",
      });
    }

    const createCount = parsedItems.filter((x) => x.action === "create").length;
    const updateCount = parsedItems.filter((x) => x.action === "update").length;
    const invalidCount = parsedItems.filter((x) => x.action === "invalid").length;

    let committedCount = 0;
    if (mode === "commit") {
      const nowIso = new Date().toISOString();
      for (const item of parsedItems) {
        if (item.action === "invalid" || item.costRs === null) continue;

        let targetProductId = item.existingProductId;
        if (targetProductId) {
          await admin
            .from("erp_products")
            .update({
              name: item.name,
              manual_cost: item.costRs,
              total_cost: item.costRs,
              ...(item.category ? { category: item.category } : {}),
              updated_at: nowIso,
            })
            .eq("organization_id", ctx.organizationId)
            .eq("id", targetProductId);
        } else {
          const { data: inserted } = await admin
            .from("erp_products")
            .insert({
              organization_id: ctx.organizationId,
              user_id: ctx.userId,
              product_type: "simple",
              code: item.protheusCode,
              sku: item.protheusCode,
              name: item.name,
              category: item.category || "Geral",
              unit: "UN",
              status: "active",
              cost_category: "material",
              uses_ppf_roll: false,
              manual_cost: item.costRs,
              extra_cost: 0,
              total_cost: item.costRs,
              suggested_price: 0,
              min_price: 0,
              stock_quantity: 0,
              min_stock_quantity: 0,
              weight_grams: 0,
              photos: [],
            })
            .select("id")
            .single();

          if (!inserted?.id) continue;
          targetProductId = String(inserted.id);
          productIdByCode.set(item.protheusCode, targetProductId);
        }

        const verifiedIso = item.verifiedDateIso ?? nowIso;

        await admin
          .from("pricing_product_costs")
          .upsert(
            {
              organization_id: ctx.organizationId,
              product_id: targetProductId,
              cost_amount: item.costRs.toFixed(2),
              cost_source: "manual",
              cost_updated_at: verifiedIso,
              ipi_pct_points: item.ipiPct.toFixed(2),
              ipi_source: "manual",
              ipi_updated_at: verifiedIso,
              default_profile_id: item.matchedProfileId,
              updated_by: ctx.userId,
              updated_at: nowIso,
            },
            { onConflict: "organization_id,product_id" }
          )
          .then(() => undefined, () => undefined);

        await admin
          .from("pricing_code_links")
          .delete()
          .eq("organization_id", ctx.organizationId)
          .eq("internal_product_id", targetProductId)
          .eq("external_system", "protheus")
          .then(() => undefined, () => undefined);

        await admin
          .from("pricing_code_links")
          .delete()
          .eq("organization_id", ctx.organizationId)
          .eq("external_system", "protheus")
          .eq("seller_id", "")
          .ilike("external_code", item.protheusCode)
          .then(() => undefined, () => undefined);

        await admin
          .from("pricing_code_links")
          .insert({
            organization_id: ctx.organizationId,
            internal_product_id: targetProductId,
            external_system: "protheus",
            seller_id: "",
            external_code: item.protheusCode,
            link_status: "confirmed",
            match_reason: "spreadsheet_import",
            confidence_score: 100,
            confirmed_by: ctx.userId,
            confirmed_at: nowIso,
            updated_at: nowIso,
          })
          .then(() => undefined, () => undefined);

        committedCount += 1;
      }
    }

    return NextResponse.json({
      success: true,
      mode,
      committedCount,
      summary: {
        totalRows: parsedItems.length,
        createCount,
        updateCount,
        invalidCount,
      },
      items: parsedItems.slice(0, 100),
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Falha ao processar planilha de produtos.";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
