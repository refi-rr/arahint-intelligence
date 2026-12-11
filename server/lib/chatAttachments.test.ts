import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  collectAttachmentTextForGovernance,
  extractBase64FromDataUrl,
  extractPdfTextFromBuffer,
  formatPromptWithAttachments,
  parseUploadedChatFile,
} from './chatAttachments.ts';

test('parseUploadedChatFile encodes PNG image as dataUrl', async () => {
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
  const att = await parseUploadedChatFile({
    originalname: 'chart.png',
    mimetype: 'image/png',
    buffer: fakePng,
  });

  assert.equal(att.kind, 'image');
  assert.equal(att.mimeType, 'image/png');
  assert.ok(att.dataUrl?.startsWith('data:image/png;base64,'));
  const parsed = extractBase64FromDataUrl(att.dataUrl);
  assert.ok(parsed);
  assert.equal(parsed.mimeType, 'image/png');
  assert.equal(Buffer.from(parsed.data, 'base64').toString('hex'), fakePng.toString('hex'));
});

test('parseUploadedChatFile extracts UTF-8 text from CSV/Markdown files', async () => {
  const csv = 'date,revenue\n2026-12-01,4200\n2026-12-02,5100\n';
  const att = await parseUploadedChatFile({
    originalname: 'sales.csv',
    mimetype: 'text/csv',
    buffer: Buffer.from(csv, 'utf8'),
  });

  assert.equal(att.kind, 'file');
  assert.equal(att.extractedText?.trim(), csv.trim());
  const prompt = formatPromptWithAttachments('Analyze revenue', [att]);
  assert.ok(prompt.includes('Analyze revenue'));
  assert.ok(prompt.includes('<attached_file name="sales.csv"'));
  assert.ok(prompt.includes('4200'));
});

test('extractPdfTextFromBuffer extracts FlateDecode PDF text streams cleanly', () => {
  const contentStream = Buffer.from('BT /F1 12 Tf 72 712 Td (Quarterly Revenue Report) Tj ET', 'latin1');
  const compressed = zlib.deflateSync(contentStream);
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 42 /Filter /FlateDecode >>\nstream\n', 'latin1'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ]);

  const extracted = extractPdfTextFromBuffer(pdf);
  assert.ok(extracted.includes('Quarterly Revenue Report'));
});

test('collectAttachmentTextForGovernance ignores image base64 and gathers file text', () => {
  const text = collectAttachmentTextForGovernance([
    {
      id: '1',
      name: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1200,
      kind: 'image',
      dataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
    },
    {
      id: '2',
      name: 'notes.txt',
      mimeType: 'text/plain',
      sizeBytes: 30,
      kind: 'file',
      extractedText: 'Email john@example.com for details',
    },
  ]);

  assert.equal(text, 'Email john@example.com for details');
});
