import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import zlib from 'node:zlib';
import type { ChatAttachment } from '../types.ts';

export const MAX_CHAT_ATTACHMENTS = 5;
export const MAX_CHAT_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_ATTACHMENT_BYTES = 6 * 1024 * 1024;
export const MAX_EXTRACTED_TEXT_CHARS = 48_000;

const RASTER_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.py',
  '.sql',
  '.sh',
  '.bash',
  '.env',
  '.ini',
  '.toml',
  '.conf',
  '.log',
  '.svg',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.rb',
  '.php',
]);

function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

export function normalizeImageMimeType(mimeType: string, filename: string): string | null {
  const lower = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if (lower === 'image/jpg') return 'image/jpeg';
  if (RASTER_IMAGE_MIME_TYPES.has(lower)) return lower;
  const ext = getExtension(filename);
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return null;
}

export function extractBase64FromDataUrl(
  dataUrl?: string
): { mimeType: string; data: string } | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match) return null;
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  if (!RASTER_IMAGE_MIME_TYPES.has(mimeType)) return null;
  return {
    mimeType,
    data: match[2].replace(/\s+/g, ''),
  };
}

function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i++;
    if (i >= raw.length) break;
    const esc = raw[i];
    if (esc === 'n') out += '\n';
    else if (esc === 'r') out += '\r';
    else if (esc === 't') out += '\t';
    else if (esc === 'b') out += '\b';
    else if (esc === 'f') out += '\f';
    else if (esc === '\\' || esc === '(' || esc === ')') out += esc;
    else if (/[0-7]/.test(esc)) {
      let oct = esc;
      if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i];
      if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += esc;
    }
  }
  return out;
}

function extractTextOperatorsFromPdfContent(content: string): string[] {
  const chunks: string[] = [];
  const btBlocks = content.match(/BT[\s\S]*?ET/g) || [content];
  for (const block of btBlocks) {
    // Match literal strings (...) followed closely by Tj, ', ", or inside [...] TJ arrays
    let i = 0;
    const lineParts: string[] = [];
    while (i < block.length) {
      if (block[i] === '(') {
        let depth = 1;
        let j = i + 1;
        while (j < block.length && depth > 0) {
          if (block[j] === '\\') {
            j += 2;
            continue;
          }
          if (block[j] === '(') depth++;
          else if (block[j] === ')') depth--;
          j++;
        }
        const literal = block.slice(i + 1, Math.max(i + 1, j - 1));
        const decoded = decodePdfLiteralString(literal);
        if (decoded && /[\p{L}\p{N}]/u.test(decoded)) {
          lineParts.push(decoded);
        }
        i = j;
        continue;
      }
      i++;
    }
    const joined = lineParts.join('').replace(/\s+/g, ' ').trim();
    if (joined) chunks.push(joined);
  }
  return chunks;
}

/**
 * Pure Node.js PDF text extractor supporting uncompressed & FlateDecode streams.
 */
export function extractPdfTextFromBuffer(buf: Buffer): string {
  const latin1 = buf.toString('latin1');
  const extracted: string[] = [];

  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(latin1)) !== null) {
    const streamRaw = Buffer.from(match[1], 'latin1');
    let decodedText = '';
    try {
      const inflated = zlib.inflateSync(streamRaw);
      decodedText = inflated.toString('latin1');
    } catch {
      decodedText = streamRaw.toString('latin1');
    }
    if (decodedText.includes('Tj') || decodedText.includes('TJ') || decodedText.includes('BT')) {
      extracted.push(...extractTextOperatorsFromPdfContent(decodedText));
    }
  }

  if (extracted.length === 0) {
    extracted.push(...extractTextOperatorsFromPdfContent(latin1));
  }

  return extracted
    .join('\n')
    .replace(/\u0000/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function extractOfficeXmlText(buffer: Buffer, kind: 'docx' | 'xlsx'): Promise<string> {
  const pyScript = `
import io, sys, zipfile, xml.etree.ElementTree as ET
raw = sys.stdin.buffer.read()
kind = sys.argv[1]
out = []
with zipfile.ZipFile(io.BytesIO(raw)) as zf:
    names = zf.namelist()
    if kind == "docx":
        targets = [n for n in ["word/document.xml", "word/header1.xml", "word/footer1.xml"] if n in names]
        for name in targets:
            root = ET.fromstring(zf.read(name))
            for p in root.iter():
                if p.tag.endswith("}p"):
                    txt = "".join(t.text or "" for t in p.iter() if t.tag.endswith("}t"))
                    if txt.strip():
                        out.append(txt)
    elif kind == "xlsx":
        shared = []
        if "xl/sharedStrings.xml" in names:
            sroot = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in sroot:
                shared.append("".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")))
        sheets = sorted(n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"))
        for sheet in sheets[:10]:
            out.append(f"## {sheet.rsplit('/', 1)[-1]}")
            wroot = ET.fromstring(zf.read(sheet))
            for row in wroot.iter():
                if row.tag.endswith("}row"):
                    cells = []
                    for c in row:
                        t_attr = c.attrib.get("t", "")
                        v = next((ch.text for ch in c if ch.tag.endswith("}v") and ch.text is not None), None)
                        if v is None:
                            inline = "".join(t.text or "" for t in c.iter() if t.tag.endswith("}t"))
                            if inline:
                                cells.append(inline)
                        elif t_attr == "s":
                            idx = int(v)
                            cells.append(shared[idx] if 0 <= idx < len(shared) else v)
                        else:
                            cells.append(v)
                    if cells:
                        out.append("\\t".join(cells))
sys.stdout.write("\\n".join(out))
`;

  return new Promise<string>((resolve) => {
    const child = execFile(
      'python3',
      ['-I', '-c', pyScript, kind],
      { timeout: 4000, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve('');
          return;
        }
        resolve(String(stdout || '').trim());
      }
    );
    child.stdin?.end(buffer);
  });
}

function isMostlyPrintableText(text: string): boolean {
  if (!text) return false;
  const sample = text.slice(0, 2000);
  let controlCount = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code === 0 || (code < 32 && code !== 9 && code !== 10 && code !== 13)) {
      controlCount++;
    }
  }
  return controlCount / sample.length < 0.08;
}

function truncateExtractedText(text: string): { text: string; truncated: boolean } {
  const cleaned = text.replace(/\u0000/g, '').trim();
  if (cleaned.length <= MAX_EXTRACTED_TEXT_CHARS) {
    return { text: cleaned, truncated: false };
  }
  return {
    text: `${cleaned.slice(0, MAX_EXTRACTED_TEXT_CHARS)}\n\n[Truncated after ${MAX_EXTRACTED_TEXT_CHARS.toLocaleString()} characters]`,
    truncated: true,
  };
}

export async function parseUploadedChatFile(input: {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}): Promise<ChatAttachment> {
  const name = (input.originalname || 'attachment').slice(0, 180);
  const sizeBytes = input.buffer.length;
  const ext = getExtension(name);
  const imageMime = normalizeImageMimeType(input.mimetype, name);

  if (imageMime) {
    if (sizeBytes > MAX_IMAGE_ATTACHMENT_BYTES) {
      throw new Error(`Image "${name}" exceeds the 6 MB image attachment limit.`);
    }
    return {
      id: crypto.randomUUID(),
      name,
      mimeType: imageMime,
      sizeBytes,
      kind: 'image',
      dataUrl: `data:${imageMime};base64,${input.buffer.toString('base64')}`,
    };
  }

  let rawExtracted = '';
  const mimeLower = String(input.mimetype || 'application/octet-stream').toLowerCase();

  if (mimeLower === 'application/pdf' || ext === '.pdf') {
    rawExtracted = extractPdfTextFromBuffer(input.buffer);
    if (!rawExtracted) {
      rawExtracted = `[PDF file attached: ${name} (${sizeBytes.toLocaleString()} bytes). No embedded text stream detected — this PDF may contain scanned images.]`;
    }
  } else if (
    ext === '.docx' ||
    mimeLower === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    rawExtracted = await extractOfficeXmlText(input.buffer, 'docx');
    if (!rawExtracted) {
      rawExtracted = `[Word document attached: ${name} (${sizeBytes.toLocaleString()} bytes). Unable to extract paragraph text.]`;
    }
  } else if (
    ext === '.xlsx' ||
    mimeLower === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    rawExtracted = await extractOfficeXmlText(input.buffer, 'xlsx');
    if (!rawExtracted) {
      rawExtracted = `[Spreadsheet attached: ${name} (${sizeBytes.toLocaleString()} bytes). Unable to extract sheet rows.]`;
    }
  } else if (
    mimeLower.startsWith('text/') ||
    mimeLower.includes('json') ||
    mimeLower.includes('xml') ||
    mimeLower.includes('yaml') ||
    mimeLower.includes('javascript') ||
    mimeLower.includes('typescript') ||
    TEXT_EXTENSIONS.has(ext)
  ) {
    rawExtracted = input.buffer.toString('utf8');
  } else {
    const utf8Candidate = input.buffer.toString('utf8');
    rawExtracted = isMostlyPrintableText(utf8Candidate)
      ? utf8Candidate
      : `[Binary file attached: ${name}, type ${input.mimetype || 'application/octet-stream'}, size ${sizeBytes.toLocaleString()} bytes. No plain text content to inline.]`;
  }

  const { text, truncated } = truncateExtractedText(rawExtracted);
  return {
    id: crypto.randomUUID(),
    name,
    mimeType: input.mimetype || 'text/plain',
    sizeBytes,
    kind: 'file',
    extractedText: text,
    truncated,
  };
}

export function formatPromptWithAttachments(
  content: string,
  attachments?: ChatAttachment[]
): string {
  const fileAttachments = (attachments || []).filter(
    (att) => att.kind === 'file' && typeof att.extractedText === 'string' && att.extractedText.trim()
  );
  if (fileAttachments.length === 0) {
    return content;
  }

  const blocks = fileAttachments.map((att) => {
    const safeName = att.name.replace(/"/g, "'");
    const safeMime = att.mimeType.replace(/"/g, "'");
    return `<attached_file name="${safeName}" mime="${safeMime}" size_bytes="${att.sizeBytes}">\n${att.extractedText}\n</attached_file>`;
  });

  const base = content.trim();
  return base ? `${base}\n\n${blocks.join('\n\n')}` : blocks.join('\n\n');
}

export function collectAttachmentTextForGovernance(attachments?: ChatAttachment[]): string {
  return (attachments || [])
    .filter((att) => att.kind === 'file' && typeof att.extractedText === 'string')
    .map((att) => att.extractedText || '')
    .filter(Boolean)
    .join('\n\n');
}
