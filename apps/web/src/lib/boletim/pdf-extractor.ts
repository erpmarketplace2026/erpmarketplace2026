export interface BoletimWebhookAttachmentInput {
  nome: string;
  mimeType: string;
  texto?: string | null;
  base64?: string | null;
}

/**
 * Extrai texto de um buffer PDF preservando quebras de linha por coordenada Y
 * (essencial para tabelas delimitadas por pipe '|' geradas pelo Protheus).
 * Importa `pdf-parse/lib/pdf-parse.js` diretamente para evitar o bug de modo debug do index.js na Vercel.
 */
export async function extractTextFromPdfBase64(base64Input: string): Promise<string> {
  const cleanBase64 = base64Input
    .replace(/^data:application\/pdf;base64,/i, "")
    .trim();
  if (!cleanBase64) return "";

  const buffer = Buffer.from(cleanBase64, "base64");
  if (buffer.length === 0) return "";

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pdfParse = require("pdf-parse/lib/pdf-parse.js") as (
    buf: Buffer,
    opts?: Record<string, unknown>
  ) => Promise<{ text?: string }>;

  const renderPage = async (pageData: any) => {
    const textContent = await pageData.getTextContent({
      normalizeWhitespace: false,
      disableCombineTextItems: false,
    });

    interface PositionedItem {
      str: string;
      x: number;
      y: number;
    }

    const items: PositionedItem[] = (textContent.items ?? []).map((it: any) => ({
      str: String(it.str ?? ""),
      x: Number(it.transform?.[4] ?? 0),
      y: Number(it.transform?.[5] ?? 0),
    }));

    // Ordena de cima para baixo (Y decrescente com tolerância de 2pt na mesma linha) e esquerda p/ direita (X crescente)
    items.sort((a, b) => {
      if (Math.abs(a.y - b.y) > 2) {
        return b.y - a.y;
      }
      return a.x - b.x;
    });

    const lines: string[] = [];
    let currentLine = "";
    let lastY: number | null = null;

    for (const item of items) {
      if (lastY === null || Math.abs(item.y - lastY) <= 2) {
        currentLine += item.str;
      } else {
        lines.push(currentLine);
        currentLine = item.str;
      }
      lastY = item.y;
    }
    if (currentLine) {
      lines.push(currentLine);
    }

    return lines.join("\n");
  };

  const parsed = await pdfParse(buffer, { pagerender: renderPage });
  return String(parsed?.text ?? "");
}

/**
 * Consolida todas as fontes de texto possíveis do payload do Google Apps Script:
 * 1. `corpoTexto` do e-mail
 * 2. Anexos `.txt` (`anexo.texto` direto ou `anexo.base64` decodificado como UTF-8/Latin1)
 * 3. Anexos `.pdf` (`anexo.texto` caso já extraído no Apps Script, ou `anexo.base64` extraído no servidor)
 */
export async function resolveBoletimTextsFromPayload(params: {
  corpoTexto?: string | null;
  anexos?: BoletimWebhookAttachmentInput[] | null;
}): Promise<string[]> {
  const texts: string[] = [];

  if (params.corpoTexto && params.corpoTexto.trim()) {
    texts.push(params.corpoTexto);
  }

  for (const anexo of params.anexos ?? []) {
    const fileName = (anexo.nome || "").toLowerCase();
    const mime = (anexo.mimeType || "").toLowerCase();

    if (anexo.texto && anexo.texto.trim()) {
      texts.push(anexo.texto);
      continue;
    }

    if (!anexo.base64 || !anexo.base64.trim()) continue;

    const isPdf = fileName.endsWith(".pdf") || mime.includes("pdf");
    const isText =
      fileName.endsWith(".txt") ||
      fileName.endsWith(".csv") ||
      mime.startsWith("text/");

    if (isPdf) {
      const pdfText = await extractTextFromPdfBase64(anexo.base64);
      if (pdfText.trim()) {
        texts.push(pdfText);
      }
    } else if (isText) {
      const cleanB64 = anexo.base64.replace(/^data:[^;]+;base64,/i, "").trim();
      const buf = Buffer.from(cleanB64, "base64");
      const decoded = buf.toString("utf8");
      if (decoded.trim()) {
        texts.push(decoded);
      }
    }
  }

  return texts;
}
