/**
 * Evaluates an expression inside the running Obsidian renderer over CDP.
 *
 * Obsidian is an Electron app; the only way to observe plugin state without a human
 * clicking around is the DevTools protocol. Usage:
 *   node scripts/cdp-eval.mjs "app.plugins.manifests['edgeever-sync']"
 */
import { request } from "node:http";

function getTargets() {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port: 9333, path: "/json/list", method: "GET" },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch (error) {
            reject(new Error(`bad /json/list: ${body.slice(0, 200)}`));
          }
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const expression = process.argv[2] ?? "1+1";

const targets = await getTargets();
// Obsidian opens several renderer targets (main window, settings, note pop-outs).
// Only the main window exposes the `app` global; settings windows are separate pages.
const pages = targets.filter((t) => t.type === "page");
const page =
  pages.find((t) => !/^设置|Settings/.test(t.title ?? "")) ?? pages[0];
if (!page) {
  console.error("no page target; is Obsidian running with --remote-debugging-port=9333?");
  process.exit(1);
}

const socket = new WebSocket(page.webSocketDebuggerUrl);

const result = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("CDP timeout")), 15000);
  socket.addEventListener("open", () => {
    socket.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: {
          expression,
          returnByValue: true,
          awaitPromise: true,
          // The plugin lives in Obsidian's own context, not an isolated world.
          includeCommandLineAPI: true,
        },
      }),
    );
  });
  socket.addEventListener("message", (event) => {
    const payload = JSON.parse(event.data);
    if (payload.id !== 1) return;
    clearTimeout(timer);
    socket.close();
    if (payload.error) return reject(new Error(JSON.stringify(payload.error)));
    const res = payload.result;
    if (res.exceptionDetails) {
      return reject(new Error(res.exceptionDetails.exception?.description ?? "eval threw"));
    }
    resolve(res.result?.value);
  });
  socket.addEventListener("error", (event) => {
    clearTimeout(timer);
    reject(new Error(`websocket error: ${event.message ?? "unknown"}`));
  });
});

console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
