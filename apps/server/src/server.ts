import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { VertoriaApplicationApi, type ApiRequest, type ApiResponse } from "./application-api.js";
import { OpenAiCompatibleNarrativeReasoningProvider } from "../../../packages/core/src/infrastructure/openai-compatible-narrative-reasoning-provider.js";
import { GeminiNarrativeReasoningProvider } from "../../../packages/core/src/infrastructure/gemini-narrative-reasoning-provider.js";
import type { NarrativeReasoningProvider } from "../../../packages/core/src/application/narrative-fact-ai.js";

const maxBodyBytes = 64 * 1024;
const maxWritingDocxBytes = 15 * 1024 * 1024;

export type ServerConfig = { host: string; port: number };
export type ServerIdentity = { app: "Vertoria"; serverVersion: string; buildId: string; startedAt: string; pid: number; port: number };
export type VertoriaServerOptions = {
  host?: string;
  port?: number;
  token?: string;
  api?: VertoriaApplicationApi;
  log?: (event: string) => void;
};

export function readServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const host = env.VERTORIA_HOST ?? "127.0.0.1";
  const portText = env.VERTORIA_PORT ?? "4780";
  const port = Number(portText);
  if (!isLoopbackAddress(host)) throw new Error("VERTORIA_HOST must be a loopback address");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("VERTORIA_PORT must be an integer from 1 to 65535");
  return { host, port };
}

export function createVertoriaServer(options: VertoriaServerOptions = {}) {
  const defaults = readServerConfig();
  const host = options.host ?? defaults.host;
  const port = options.port ?? defaults.port;
  if (!isLoopbackAddress(host)) throw new Error("Server host must be a loopback address");
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Server port must be from 0 to 65535");
  const configuredNarrativeProvider=readNarrativeReasoningProvider(process.env);
  const api = options.api ?? new VertoriaApplicationApi({
    ...(options.token === undefined ? {} : { token: options.token }),
    ...(options.log === undefined ? {} : { log: options.log }),
    ...(configuredNarrativeProvider?{narrativeReasoningProvider:configuredNarrativeProvider}:{}),
  });
  const log = options.log ?? (() => undefined);
  const startedAt = new Date().toISOString();
  const buildId = process.env.VERTORIA_BUILD_ID ?? createBuildId();
  const server = createHttpServer((request, response) => {
    const address = server.address();
    const activePort = address && typeof address !== "string" ? address.port : port;
    void handleHttpRequest(request, response, api, { app: "Vertoria", serverVersion: process.env.VERTORIA_SERVER_VERSION ?? "0.1.0", buildId, startedAt, pid: process.pid, port: activePort });
  });

  return {
    server,
    api,
    host,
    port,
    listen: () => new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        log("server.start");
        resolve();
      });
    }),
    close: async () => {
      if (server.listening) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await api.close();
      log("server.stop");
    },
  };
}

export function readNarrativeReasoningProvider(env:NodeJS.ProcessEnv):NarrativeReasoningProvider|undefined{
  if(env.VERTORIA_ALLOW_LIVE_AI_SMOKE!=="1")return undefined;
  const provider=(env.VERTORIA_NARRATIVE_AI_PROVIDER??"openai-compatible").trim().toLocaleLowerCase("en-US"),model=env.VERTORIA_NARRATIVE_AI_MODEL,apiKey=env.VERTORIA_NARRATIVE_AI_API_KEY;
  if(!model||!apiKey)throw new Error("Live narrative AI opt-in requires model and API key environment variables");
  if(provider==="gemini")return new GeminiNarrativeReasoningProvider({model,apiKey});
  if(provider==="openai-compatible"){const baseUrl=env.VERTORIA_NARRATIVE_AI_BASE_URL;if(!baseUrl)throw new Error("OpenAI-compatible narrative AI requires an endpoint");return new OpenAiCompatibleNarrativeReasoningProvider({baseUrl,model,apiKey});}
  throw new Error("VERTORIA_NARRATIVE_AI_PROVIDER must be gemini or openai-compatible");
}

async function handleHttpRequest(request: IncomingMessage, response: ServerResponse, api: VertoriaApplicationApi, identity: ServerIdentity): Promise<void> {
  try {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    if (requestUrl.pathname === "/health") {
      if (!isAllowedHostHeader(headerValue(request, "host") as string | undefined) || !isAllowedHealthOrigin(headerValue(request, "origin"), headerValue(request, "host"))) {
        sendJson(response, { statusCode: 403, body: { error: { code: "ORIGIN_NOT_ALLOWED", message: "Request origin is not allowed" } } });
        return;
      }
      sendJson(response, { statusCode: 200, body: { data: identity } });
      return;
    }
    if (requestUrl.pathname !== "/health" && !requestUrl.pathname.startsWith("/api/")) {
      if (!isAllowedHostHeader(headerValue(request, "host") as string | undefined)) {
        const body = "Request host is not allowed";
        response.writeHead(403, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
        response.end(body);
        return;
      }
      await serveWeb(requestUrl.pathname, api.token, response);
      return;
    }
    const body = await readBody(request);
    const headers: ApiRequest["headers"] = {
      host: headerValue(request, "host"),
      origin: headerValue(request, "origin"),
      "x-vertoria-token": headerValue(request, "x-vertoria-token"),
      "x-writing-client": headerValue(request, "x-writing-client"),
      "x-writing-lease": headerValue(request, "x-writing-lease"),
      "if-match": headerValue(request, "if-match"),
    };
    const result = await api.handle({ method: request.method ?? "GET", url: request.url ?? "/", headers, ...(body === undefined ? {} : { body }) });
    sendJson(response, result);
  } catch (error) {
    const result: ApiResponse = error instanceof HttpInputError
      ? { statusCode: error.statusCode, body: { error: { code: error.code, message: error.message } } }
      : { statusCode: 400, body: { error: { code: "INVALID_INPUT", message: "Request could not be processed" } } };
    sendJson(response, result);
  }
}

function createBuildId(): string {
  try { return createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url))).digest("hex").slice(0, 12); }
  catch { return "development"; }
}

const webRoot = resolve(process.cwd(), "apps/web/dist");
const contentTypes: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

async function serveWeb(pathname: string, token: string, response: ServerResponse): Promise<void> {
  try {
    const decodedPath = decodeURIComponent(pathname);
    const requested = decodedPath === "/" || !extname(decodedPath) ? "index.html" : decodedPath.slice(1);
    const filePath = resolve(webRoot, requested);
    if (filePath !== webRoot && !filePath.startsWith(`${webRoot}${sep}`)) throw new Error("outside web root");
    if (!(await stat(filePath)).isFile()) throw new Error("not a file");
    let body = await readFile(filePath);
    const extension = extname(filePath).toLowerCase();
    const type = contentTypes[extension] ?? "application/octet-stream";
    if (extension === ".html") body = Buffer.from(body.toString("utf8").replace("__VERTORIA_RUNTIME_TOKEN__", token));
    response.writeHead(200, {
      "content-type": type,
      "content-length": body.byteLength,
      "cache-control": extension === ".html" ? "no-store" : "public, max-age=3600",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
      "cross-origin-opener-policy": "same-origin",
    });
    response.end(body);
  } catch {
    const status = await stat(webRoot).then(() => 404, () => 503);
    const body = status === 503 ? "OpenProduction UI build is unavailable. Run npm run build:web." : "Not found";
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.end(body);
  }
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  if (request.method === "GET" || request.method === "HEAD" || request.method === "DELETE") return undefined;
  const contentType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  const writingPath = /^\/api\/v1\/projects\/[^/]+\/writing\/documents(?:\/[^/]+)?$/.test(new URL(request.url ?? "/", "http://localhost").pathname);
  const rawDocx = writingPath && (request.method === "POST" || request.method === "PUT");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const value of request) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    length += chunk.length;
    if (length > (rawDocx ? maxWritingDocxBytes : maxBodyBytes)) throw new HttpInputError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the size limit");
    chunks.push(chunk);
  }
  if (length === 0) return undefined;
  if (rawDocx) {
    if (contentType !== "application/vnd.openxmlformats-officedocument.wordprocessingml.document") throw new HttpInputError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be the DOCX media type");
    return new Uint8Array(Buffer.concat(chunks));
  }
  if (contentType !== "application/json") throw new HttpInputError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json");
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch { throw new HttpInputError(400, "MALFORMED_BODY", "Request body must be valid JSON"); }
}

function headerValue(request: IncomingMessage, name: string): string | string[] | undefined {
  return request.headers[name] as string | string[] | undefined;
}

function sendJson(response: ServerResponse, result: ApiResponse): void {
  if (result.bytes && result.contentType) {
    response.writeHead(result.statusCode, {
      "content-type": result.contentType,
      "content-length": result.bytes.byteLength,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": "inline",
      ...(result.etag ? { etag: `\"${result.etag}\"` } : {}),
    });
    response.end(result.bytes);
    return;
  }
  const body = JSON.stringify(result.body);
  response.writeHead(result.statusCode, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store", "x-content-type-options": "nosniff", ...(result.etag ? { etag: `\"${result.etag}\"` } : {}) });
  response.end(body);
}

function isLoopbackAddress(host: string): boolean {
  const normalized = host.toLowerCase();
  if (normalized === "localhost" || normalized === "::1" || normalized === "[::1]") return true;
  if (isIP(normalized) !== 4) return false;
  return normalized.startsWith("127.");
}

class HttpInputError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

export function isAllowedHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  try {
    const hostname = new URL(`http://${hostHeader}`).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return isLoopbackAddress(hostname);
  } catch { return false; }
}

function isAllowedHealthOrigin(origin: string | string[] | undefined, hostHeader: string | string[] | undefined): boolean {
  if (origin === undefined) return true;
  if (typeof origin !== "string" || typeof hostHeader !== "string") return false;
  try {
    const parsedOrigin = new URL(origin);
    const parsedHost = new URL(`http://${hostHeader}`);
    return parsedOrigin.protocol === "http:" && isLoopbackAddress(parsedOrigin.hostname) &&
      (parsedOrigin.host === parsedHost.host || origin === (process.env.VERTORIA_DEV_ORIGIN ?? "http://127.0.0.1:5173"));
  } catch { return false; }
}
