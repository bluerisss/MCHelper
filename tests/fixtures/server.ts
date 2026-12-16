import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const FIXTURE_DIR = dirname(fileURLToPath(import.meta.url));

export interface FixtureServer {
  readonly origin: string;
  url(path: string): string;
  close(): Promise<void>;
}

/**
 * Serves the local HTML fixtures over HTTP.
 *
 * Tests run against this, never against the live game: Phase 1 tests must not
 * depend on network access to a third-party service or on any account.
 */
export const startFixtureServer = async (): Promise<FixtureServer> => {
  const server: Server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0] ?? "/";

    if (path === "/redirect-me") {
      response.writeHead(302, { Location: "/canvas-page.html" });
      response.end();
      return;
    }
    if (path === "/missing-on-purpose") {
      response.writeHead(404, { "Content-Type": "text/plain" });
      response.end("not found");
      return;
    }

    const name = path === "/" ? "/dom-page.html" : path;
    if (!/^\/[a-z0-9-]+\.html$/.test(name)) {
      response.writeHead(404, { "Content-Type": "text/plain" });
      response.end("not found");
      return;
    }

    readFile(join(FIXTURE_DIR, name.slice(1)), "utf8").then(
      (body) => {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(body);
      },
      () => {
        response.writeHead(404, { "Content-Type": "text/plain" });
        response.end("not found");
      },
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Fixture server failed to bind a port.");
  const origin = `http://127.0.0.1:${String(address.port)}`;

  return {
    origin,
    url: (path) => new URL(path, origin).toString(),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      }),
  };
};
