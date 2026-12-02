import { cp, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";

const root = await mkdtemp(path.join(os.tmpdir(), "vertoria-m2c-manual-"));
const repository = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1").replaceAll("%20", " ").replaceAll("/", path.sep));
await cp(path.join(repository, "fixtures", "sds-v1-minimal"), path.join(root, "temporary-sds-project"), { recursive: true });
await writeFile(path.join(root, "Capítulo de prueba.docx"), makeDocx(["Título de prueba", "José María y los niños.", "Segundo párrafo sintético."]));
await writeFile(path.join(root, "Producción.pdf"), makePdf(["Pagina uno de prueba", "Pagina dos de prueba"]));
await writeFile(path.join(root, "Escaneo sin texto.pdf"), makePdf([""]));
console.log(root);

function makeDocx(paragraphs) {
  const body = paragraphs.map((text, i) => `<w:p><w:pPr>${i === 0 ? '<w:pStyle w:val="Heading1"/>' : ""}</w:pPr><w:r><w:t>${xmlEscape(text)}</w:t></w:r></w:p>`).join("");
  return zip({ "[Content_Types].xml": "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>", "_rels/.rels": "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"r1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>", "word/document.xml": `<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>${body}<w:sectPr/></w:body></w:document>` });
}
function makePdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`];
  pages.forEach((text, i) => { const page = 3 + i * 2; const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`; objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents ${page + 1} 0 R >>`, `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`); });
  let out = "%PDF-1.4\n"; const offsets = [0]; objects.forEach((object, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(out); out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`; return Buffer.from(out, "binary");
}
function zip(entries) {
  const local = []; const central = []; let offset = 0;
  for (const [name, content] of Object.entries(entries)) { const filename = Buffer.from(name); const raw = Buffer.from(content); const compressed = deflateRawSync(raw); const crc = crc32(raw); const localHeader = Buffer.alloc(30); localHeader.writeUInt32LE(0x04034b50); localHeader.writeUInt16LE(20, 4); localHeader.writeUInt16LE(0x800, 6); localHeader.writeUInt16LE(8, 8); localHeader.writeUInt32LE(crc, 14); localHeader.writeUInt32LE(compressed.length, 18); localHeader.writeUInt32LE(raw.length, 22); localHeader.writeUInt16LE(filename.length, 26); local.push(localHeader, filename, compressed); const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(0x800, 8); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(crc, 16); entry.writeUInt32LE(compressed.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(filename.length, 28); entry.writeUInt32LE(offset, 42); central.push(entry, filename); offset += localHeader.length + filename.length + compressed.length; }
  const directory = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16); return Buffer.concat([...local, directory, end]);
}
function crc32(bytes) { let value = 0xffffffff; for (const byte of bytes) { value ^= byte; for (let i = 0; i < 8; i++) value = value >>> 1 ^ (value & 1 ? 0xedb88320 : 0); } return (value ^ 0xffffffff) >>> 0; }
function xmlEscape(value) { return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
