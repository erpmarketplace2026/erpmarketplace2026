import { parseSpreadsheetBuffer } from "@/lib/shopee/spreadsheet-parser";
import { PricingApiError } from "./feature-flag";

export const CODE_LINKS_IMPORT_LIMITS = {
  MAX_FILE_BYTES: 2 * 1024 * 1024, // 2 MB
  MAX_ROWS: 2000,
} as const;

export type ExternalCodeSystem = "protheus" | "mercadolivre_sku" | "shopee_sku";

export interface InternalProductForMatching {
  id: string;
  code: string;
  sku: string;
  ean: string | null;
  name: string;
}

export interface UnlinkedMarketplaceCandidate {
  canonicalListingKey: string;
  platform: "mercadolivre" | "shopee";
  sellerId: string;
  externalSku: string | null;
  ean?: string | null;
  title: string;
}

export interface ComputedCodeLinkSuggestion {
  canonicalListingKey: string;
  internalProductId: string;
  internalProductSku: string;
  internalProductName: string;
  externalSystem: "mercadolivre_sku" | "shopee_sku";
  sellerId: string;
  externalCode: string;
  linkStatus: "suggested";
  matchReason: "exact_sku" | "ean" | "similar_code" | "similar_title";
  confidenceScore: number;
}

function normalizeAlnum(raw?: string | null): string {
  return (raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function tokenizeTitle(raw?: string | null): Set<string> {
  const words = (raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  return new Set(words);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  a.forEach((token) => {
    if (b.has(token)) intersection += 1;
  });
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Gera sugestões de vínculo De-Para (código igual, EAN igual, código parecido ou título similar).
 * REGRA OBRIGATÓRIA: toda sugestão nasce com `linkStatus: "suggested"`, NUNCA confirmada automaticamente!
 */
export function computeCodeLinkSuggestions(params: {
  products: ReadonlyArray<InternalProductForMatching>;
  unlinkedCandidates: ReadonlyArray<UnlinkedMarketplaceCandidate>;
  alreadyConfirmedKeys: ReadonlySet<string>; // `${externalSystem}:${sellerId}:${UPPER(externalCode)}`
}): ComputedCodeLinkSuggestion[] {
  const { products, unlinkedCandidates, alreadyConfirmedKeys } = params;
  if (products.length === 0 || unlinkedCandidates.length === 0) {
    return [];
  }

  const preparedProducts = products.map((p) => ({
    raw: p,
    normSku: normalizeAlnum(p.sku),
    normCode: normalizeAlnum(p.code),
    normEan: p.ean && p.ean.trim().length >= 8 ? p.ean.replace(/\D/g, "") : "",
    titleTokens: tokenizeTitle(p.name),
  }));

  const suggestions: ComputedCodeLinkSuggestion[] = [];
  const emittedPairs = new Set<string>();

  for (const cand of unlinkedCandidates) {
    const extSku = cand.externalSku?.trim() || "";
    const externalSystem: "mercadolivre_sku" | "shopee_sku" =
      cand.platform === "mercadolivre" ? "mercadolivre_sku" : "shopee_sku";

    const externalCode = extSku || cand.canonicalListingKey;
    const confirmedLookup = `${externalSystem}:${cand.sellerId}:${externalCode.toUpperCase()}`;
    if (alreadyConfirmedKeys.has(confirmedLookup)) {
      continue;
    }

    const candNormSku = normalizeAlnum(extSku);
    const candEan = cand.ean && cand.ean.trim().length >= 8 ? cand.ean.replace(/\D/g, "") : "";
    const candTokens = tokenizeTitle(cand.title);

    let bestMatch: {
      prod: InternalProductForMatching;
      reason: ComputedCodeLinkSuggestion["matchReason"];
      score: number;
    } | null = null;

    for (const pp of preparedProducts) {
      if (candEan && pp.normEan && candEan === pp.normEan) {
        bestMatch = { prod: pp.raw, reason: "ean", score: 99 };
        break;
      }

      if (
        candNormSku.length >= 2 &&
        (candNormSku === pp.normSku || candNormSku === pp.normCode)
      ) {
        bestMatch = { prod: pp.raw, reason: "exact_sku", score: 98 };
        break;
      }

      if (
        candNormSku.length >= 4 &&
        pp.normSku.length >= 4 &&
        (candNormSku.startsWith(pp.normSku) || pp.normSku.startsWith(candNormSku))
      ) {
        if (!bestMatch || bestMatch.score < 84) {
          bestMatch = { prod: pp.raw, reason: "similar_code", score: 84 };
        }
        continue;
      }

      const sim = jaccardSimilarity(candTokens, pp.titleTokens);
      if (sim >= 0.6) {
        const score = Math.min(80, Math.round(sim * 100));
        if (!bestMatch || score > bestMatch.score) {
          bestMatch = { prod: pp.raw, reason: "similar_title", score };
        }
      }
    }

    if (bestMatch && extSku) {
      const pairKey = `${bestMatch.prod.id}:${externalSystem}:${cand.sellerId}:${extSku.toUpperCase()}`;
      if (!emittedPairs.has(pairKey)) {
        emittedPairs.add(pairKey);
        suggestions.push({
          canonicalListingKey: cand.canonicalListingKey,
          internalProductId: bestMatch.prod.id,
          internalProductSku: bestMatch.prod.sku,
          internalProductName: bestMatch.prod.name,
          externalSystem,
          sellerId: cand.sellerId,
          externalCode: extSku,
          linkStatus: "suggested",
          matchReason: bestMatch.reason,
          confidenceScore: bestMatch.score,
        });
      }
    }
  }

  return suggestions;
}

export interface ExistingConfirmedLinkRef {
  internalProductId: string;
  internalProductSku: string;
  externalSystem: ExternalCodeSystem;
  sellerId: string;
  externalCode: string;
}

export interface SpreadsheetLinkPreviewItem {
  rowNumber: number;
  internalProductId: string;
  internalProductSku: string;
  externalSystem: ExternalCodeSystem;
  sellerId: string;
  externalCode: string;
  status: "ready" | "already_linked" | "conflict_in_sheet" | "conflict_existing_db";
  conflictMessage?: string;
}

export interface SpreadsheetLinkInvalidRow {
  rowNumber: number;
  rawInternalCode: string;
  reason: string;
}

export interface SpreadsheetLinksPreviewResult {
  totalSpreadsheetRows: number;
  readyToImportCount: number;
  alreadyLinkedCount: number;
  conflictCount: number;
  invalidCount: number;
  items: SpreadsheetLinkPreviewItem[];
  invalidRows: SpreadsheetLinkInvalidRow[];
}

function pickFirst(row: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    const val = row[k];
    if (val !== undefined && val.trim() !== "") {
      return val.trim();
    }
  }
  return "";
}

function normalizeSystemAlias(raw: string): ExternalCodeSystem | null {
  const s = raw.trim().toLowerCase();
  if (s === "protheus" || s === "totvs" || s === "erp_protheus") return "protheus";
  if (
    s === "mercadolivre_sku" ||
    s === "mercadolivre" ||
    s === "ml" ||
    s === "sku_ml"
  ) {
    return "mercadolivre_sku";
  }
  if (s === "shopee_sku" || s === "shopee" || s === "sku_shopee") {
    return "shopee_sku";
  }
  return null;
}

/**
 * Analisa uma planilha `.xlsx` / `.csv` / `.tsv` de correspondência De-Para com limites rígidos
 * de tamanho (<= 2 MB) e linhas (<= 2.000), gerando pré-visualização obrigatória e detectando:
 * - Produto interno inexistente na organização
 * - Conflito dentro da própria planilha (mesmo código externo apontando para dois produtos diferentes)
 * - Conflito com vínculo já confirmado no banco para outro produto interno
 *
 * Aceita dois layouts de planilha:
 * 1. Colunas em linha única: `sku_interno` + `codigo_protheus` + `sku_ml` + `sku_shopee` (+ `seller_id` opcional)
 * 2. Formato par chave-valor: `sku_interno` + `sistema_externo` (`protheus`/`ml`/`shopee`) + `codigo_externo`
 */
export function previewCodeLinksSpreadsheet(params: {
  buffer: Buffer;
  fileName: string;
  products: ReadonlyArray<InternalProductForMatching>;
  existingConfirmedLinks: ReadonlyArray<ExistingConfirmedLinkRef>;
}): SpreadsheetLinksPreviewResult {
  const { buffer, fileName, products, existingConfirmedLinks } = params;

  if (!buffer || buffer.length === 0) {
    throw new PricingApiError(400, "EMPTY_IMPORT_FILE", "O arquivo enviado está vazio.");
  }
  if (buffer.length > CODE_LINKS_IMPORT_LIMITS.MAX_FILE_BYTES) {
    throw new PricingApiError(
      400,
      "IMPORT_FILE_TOO_LARGE",
      `A planilha excede o tamanho máximo permitido de ${
        CODE_LINKS_IMPORT_LIMITS.MAX_FILE_BYTES / (1024 * 1024)
      } MB.`
    );
  }

  const parsed = parseSpreadsheetBuffer(buffer, fileName);
  if (parsed.rows.length === 0) {
    throw new PricingApiError(
      400,
      "EMPTY_IMPORT_ROWS",
      "A planilha não contém linhas de dados válidas para importação."
    );
  }
  if (parsed.rows.length > CODE_LINKS_IMPORT_LIMITS.MAX_ROWS) {
    throw new PricingApiError(
      400,
      "IMPORT_TOO_MANY_ROWS",
      `A planilha possui ${parsed.rows.length} linhas, acima do limite máximo de ${CODE_LINKS_IMPORT_LIMITS.MAX_ROWS} linhas por importação.`
    );
  }

  const productBySkuOrCode = new Map<string, InternalProductForMatching>();
  for (const p of products) {
    productBySkuOrCode.set(p.sku.trim().toUpperCase(), p);
    productBySkuOrCode.set(p.code.trim().toUpperCase(), p);
  }

  const dbConfirmedByKey = new Map<string, ExistingConfirmedLinkRef>();
  for (const link of existingConfirmedLinks) {
    const key = `${link.externalSystem}:${link.sellerId}:${link.externalCode.trim().toUpperCase()}`;
    dbConfirmedByKey.set(key, link);
  }

  const seenInSheetByKey = new Map<string, { productId: string; productSku: string; rowNumber: number }>();
  const items: SpreadsheetLinkPreviewItem[] = [];
  const invalidRows: SpreadsheetLinkInvalidRow[] = [];

  parsed.rows.forEach((row, idx) => {
    const rowNumber = idx + 2;
    const rawInternal = pickFirst(row, [
      "sku_interno",
      "sku_erp",
      "codigo_interno",
      "produto_interno",
      "sku_produto",
      "sku",
      "code",
    ]);

    if (!rawInternal) {
      invalidRows.push({
        rowNumber,
        rawInternalCode: "",
        reason: "Coluna de SKU/código do produto interno ausente ou vazia.",
      });
      return;
    }

    const matchedProd = productBySkuOrCode.get(rawInternal.toUpperCase());
    if (!matchedProd) {
      invalidRows.push({
        rowNumber,
        rawInternalCode: rawInternal,
        reason: `Produto interno "${rawInternal}" não encontrado no cadastro desta organização.`,
      });
      return;
    }

    const sellerId = pickFirst(row, ["seller_id", "shop_id", "id_loja", "loja"]);
    const explicitSystemRaw = pickFirst(row, [
      "sistema_externo",
      "external_system",
      "origem",
      "sistema",
    ]);
    const explicitExtCode = pickFirst(row, ["codigo_externo", "external_code"]);

    const extractedPairs: Array<{
      externalSystem: ExternalCodeSystem;
      sellerId: string;
      externalCode: string;
    }> = [];

    if (explicitSystemRaw || explicitExtCode) {
      const sys = normalizeSystemAlias(explicitSystemRaw);
      if (!sys || !explicitExtCode) {
        invalidRows.push({
          rowNumber,
          rawInternalCode: rawInternal,
          reason:
            'Formato inválido: informe "sistema_externo" (protheus, ml ou shopee) e "codigo_externo".',
        });
        return;
      }
      extractedPairs.push({
        externalSystem: sys,
        sellerId: sys === "protheus" ? "" : sellerId,
        externalCode: explicitExtCode,
      });
    } else {
      const protheusCode = pickFirst(row, [
        "codigo_protheus",
        "protheus_code",
        "protheus",
        "cod_protheus",
      ]);
      const mlSku = pickFirst(row, [
        "sku_ml",
        "sku_mercadolivre",
        "sku_mercado_livre",
        "mercadolivre_sku",
      ]);
      const shopeeSku = pickFirst(row, ["sku_shopee", "shopee_sku"]);

      if (protheusCode) {
        extractedPairs.push({
          externalSystem: "protheus",
          sellerId: "",
          externalCode: protheusCode,
        });
      }
      if (mlSku) {
        extractedPairs.push({
          externalSystem: "mercadolivre_sku",
          sellerId,
          externalCode: mlSku,
        });
      }
      if (shopeeSku) {
        extractedPairs.push({
          externalSystem: "shopee_sku",
          sellerId,
          externalCode: shopeeSku,
        });
      }

      if (extractedPairs.length === 0) {
        invalidRows.push({
          rowNumber,
          rawInternalCode: rawInternal,
          reason:
            "Nenhum código externo preenchido na linha (informe codigo_protheus, sku_ml ou sku_shopee).",
        });
        return;
      }
    }

    for (const pair of extractedPairs) {
      const lookupKey = `${pair.externalSystem}:${pair.sellerId}:${pair.externalCode.toUpperCase()}`;

      // 1. Conflito na própria planilha
      const prevInSheet = seenInSheetByKey.get(lookupKey);
      if (prevInSheet && prevInSheet.productId !== matchedProd.id) {
        items.push({
          rowNumber,
          internalProductId: matchedProd.id,
          internalProductSku: matchedProd.sku,
          externalSystem: pair.externalSystem,
          sellerId: pair.sellerId,
          externalCode: pair.externalCode,
          status: "conflict_in_sheet",
          conflictMessage: `Conflito na planilha: o código "${pair.externalCode}" (${pair.externalSystem}) já foi associado ao produto "${prevInSheet.productSku}" na linha ${prevInSheet.rowNumber}.`,
        });
        continue;
      }
      seenInSheetByKey.set(lookupKey, {
        productId: matchedProd.id,
        productSku: matchedProd.sku,
        rowNumber,
      });

      // 2. Conflito ou igualdade com vínculo já confirmado no banco
      const existingDb = dbConfirmedByKey.get(lookupKey);
      if (existingDb) {
        if (existingDb.internalProductId === matchedProd.id) {
          items.push({
            rowNumber,
            internalProductId: matchedProd.id,
            internalProductSku: matchedProd.sku,
            externalSystem: pair.externalSystem,
            sellerId: pair.sellerId,
            externalCode: pair.externalCode,
            status: "already_linked",
          });
        } else {
          items.push({
            rowNumber,
            internalProductId: matchedProd.id,
            internalProductSku: matchedProd.sku,
            externalSystem: pair.externalSystem,
            sellerId: pair.sellerId,
            externalCode: pair.externalCode,
            status: "conflict_existing_db",
            conflictMessage: `Conflito com vínculo ativo: o código "${pair.externalCode}" (${pair.externalSystem}) já está confirmado para o produto interno "${existingDb.internalProductSku}".`,
          });
        }
        continue;
      }

      items.push({
        rowNumber,
        internalProductId: matchedProd.id,
        internalProductSku: matchedProd.sku,
        externalSystem: pair.externalSystem,
        sellerId: pair.sellerId,
        externalCode: pair.externalCode,
        status: "ready",
      });
    }
  });

  return {
    totalSpreadsheetRows: parsed.rows.length,
    readyToImportCount: items.filter((i) => i.status === "ready").length,
    alreadyLinkedCount: items.filter((i) => i.status === "already_linked").length,
    conflictCount: items.filter(
      (i) => i.status === "conflict_in_sheet" || i.status === "conflict_existing_db"
    ).length,
    invalidCount: invalidRows.length,
    items,
    invalidRows,
  };
}
