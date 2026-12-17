import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { ControlError, type Orchestrator } from "@gamepilot/control";
import { EventStream, readJsonBody, sendJson, serveStatic } from "./http";

export interface ControlServerOptions {
  readonly orchestrator: Orchestrator;
  readonly publicDir: string;
  readonly port: number;
  /**
   * Interface to bind. Defaults to loopback: the panel drives real accounts
   * and has no authentication, so it must not be reachable from the network.
   */
  readonly host?: string;
}

export interface RunningServer {
  readonly url: string;
  close(): Promise<void>;
}

const ACCOUNT_ROUTE = /^\/api\/accounts\/([A-Za-z0-9._-]+)(?:\/(.+))?$/;

export const startControlServer = async (options: ControlServerOptions): Promise<RunningServer> => {
  const { orchestrator, publicDir } = options;
  const host = options.host ?? "127.0.0.1";
  const streams = new Set<EventStream>();

  const unsubscribe = orchestrator.subscribe((event) => {
    for (const stream of streams) {
      if (stream.closed) streams.delete(stream);
      else stream.send(event);
    }
  });

  const heartbeat = setInterval(() => {
    for (const stream of streams) {
      if (stream.closed) streams.delete(stream);
      else stream.ping();
    }
  }, 25_000);
  heartbeat.unref();

  const server: Server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      const text = error instanceof Error ? error.message : String(error);
      if (!response.headersSent) sendJson(response, 500, { error: text });
      else response.end();
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    const path = url.pathname;
    const method = request.method ?? "GET";

    // --- events ---
    if (path === "/api/events" && method === "GET") {
      const stream = new EventStream(response);
      streams.add(stream);
      stream.send({ type: "state", state: orchestrator.state() });
      for (const entry of orchestrator.recentLogs()) stream.send({ type: "log", entry });
      return;
    }

    // --- state ---
    if (path === "/api/state" && method === "GET") {
      sendJson(response, 200, { state: orchestrator.state(), logs: orchestrator.recentLogs() });
      return;
    }

    // --- registry ---
    if (path === "/api/accounts" && method === "POST") {
      try {
        const body = (await readJsonBody(request)) as Record<string, unknown>;
        const account = await orchestrator.addAccount({
          id: String(body["id"] ?? "").trim(),
          username: String(body["username"] ?? ""),
          password: String(body["password"] ?? ""),
          ...(typeof body["label"] === "string" ? { label: body["label"] } : {}),
          ...(typeof body["server"] === "string" ? { server: body["server"] } : {}),
          ...(typeof body["enabled"] === "boolean" ? { enabled: body["enabled"] } : {}),
        });
        sendJson(response, 201, { account });
      } catch (error) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    // --- account actions ---
    const match = ACCOUNT_ROUTE.exec(path);
    if (match !== null && method === "DELETE" && (match[2] ?? "") === "") {
      try {
        await orchestrator.removeAccount(match[1] ?? "");
        sendJson(response, 200, { removed: match[1] });
      } catch (error) {
        const status = error instanceof ControlError ? 400 : 500;
        sendJson(response, status, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (match !== null && method === "POST") {
      const accountId = match[1] ?? "";
      const action = match[2] ?? "";
      try {
        switch (action) {
          case "login":
            sendJson(response, 200, { account: await orchestrator.login(accountId) });
            return;
          case "logout":
            sendJson(response, 200, { account: await orchestrator.logout(accountId) });
            return;
          case "refresh":
            sendJson(response, 200, { account: await orchestrator.refresh(accountId) });
            return;
          case "reveal":
            sendJson(response, 200, { account: await orchestrator.reveal(accountId) });
            return;
          case "hide":
            sendJson(response, 200, { account: await orchestrator.hide(accountId) });
            return;
          default: {
            const optionsMatch = /^tasks\/([A-Za-z0-9._-]+)\/options$/.exec(action);
            if (optionsMatch !== null) {
              const body = (await readJsonBody(request)) as Record<string, unknown>;
              sendJson(response, 200, {
                account: await orchestrator.setTaskOptions(accountId, optionsMatch[1] ?? "", body),
              });
              return;
            }

            const choicesMatch = /^tasks\/([A-Za-z0-9._-]+)\/choices$/.exec(action);
            if (choicesMatch !== null) {
              const taskId = choicesMatch[1] ?? "";
              sendJson(response, 200, {
                choices: await orchestrator.taskChoices(accountId, taskId),
                selected: orchestrator.taskOptions(accountId, taskId),
              });
              return;
            }

            const taskMatch = /^tasks\/([A-Za-z0-9._-]+)\/(start|stop)$/.exec(action);
            if (taskMatch === null) break;
            const taskId = taskMatch[1] ?? "";
            if (taskMatch[2] === "start") {
              const body = (await readJsonBody(request)) as { dailyLimit?: number; intervalMinutes?: number };
              sendJson(response, 200, {
                account: orchestrator.startTask(accountId, taskId, {
                  ...(typeof body.dailyLimit === "number" ? { dailyLimit: body.dailyLimit } : {}),
                  ...(typeof body.intervalMinutes === "number"
                    ? { minIntervalMs: body.intervalMinutes * 60_000 }
                    : {}),
                }),
              });
            } else {
              sendJson(response, 200, { account: orchestrator.stopTask(accountId, taskId) });
            }
            return;
          }
        }
      } catch (error) {
        const status = error instanceof ControlError ? 400 : 500;
        sendJson(response, status, { error: error instanceof Error ? error.message : String(error) });
        return;
      }
    }

    if (path.startsWith("/api/")) {
      sendJson(response, 404, { error: `No route for ${method} ${path}` });
      return;
    }

    if (method === "GET" && (await serveStatic(response, publicDir, path))) return;

    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const port = address !== null && typeof address !== "string" ? address.port : options.port;

  return {
    url: `http://${host}:${String(port)}`,
    close: async () => {
      clearInterval(heartbeat);
      unsubscribe();
      for (const stream of streams) stream.close();
      streams.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};
