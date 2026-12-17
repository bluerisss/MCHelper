import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

export const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(payload);
};

export const readJsonBody = async (request: IncomingMessage, limitBytes = 64 * 1024): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > limitBytes) throw new Error("Request body too large.");
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Request body is not valid JSON.");
  }
};

/**
 * Serves a file from `root`, refusing anything that escapes it.
 *
 * The panel is local-only, but a traversal bug would still hand out arbitrary
 * files from the operator's disk - including `accounts.json`.
 */
export const serveStatic = async (
  response: ServerResponse,
  root: string,
  requestPath: string,
): Promise<boolean> => {
  const relative = normalize(requestPath === "/" ? "/index.html" : requestPath).replace(/^(\.\.[/\\])+/, "");
  const target = join(root, relative);
  if (!target.startsWith(root + sep) && target !== join(root, "index.html")) return false;

  let body: Buffer;
  try {
    body = await readFile(target);
  } catch {
    return false;
  }

  response.writeHead(200, {
    "Content-Type": CONTENT_TYPES[extname(target)] ?? "application/octet-stream",
    "Cache-Control": "no-store",
  });
  response.end(body);
  return true;
};

/** Minimal server-sent-events writer. */
export class EventStream {
  readonly #response: ServerResponse;
  #closed = false;

  public constructor(response: ServerResponse) {
    this.#response = response;
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    response.write(": connected\n\n");
    response.on("close", () => {
      this.#closed = true;
    });
  }

  public get closed(): boolean {
    return this.#closed;
  }

  public send(data: unknown): void {
    if (this.#closed) return;
    this.#response.write(`data: ${JSON.stringify(data)}\n\n`);
  }

  /** Comment frame: keeps proxies and idle sockets from dropping the stream. */
  public ping(): void {
    if (!this.#closed) this.#response.write(": ping\n\n");
  }

  public close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#response.end();
  }
}
