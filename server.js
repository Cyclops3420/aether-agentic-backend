import express from "express";
import cors from "cors";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { server as wisp } from "@mercuryworkshop/wisp-js/server";
import { scramjetPath } from "@mercuryworkshop/scramjet/path";
import { controllerPath } from "@mercuryworkshop/scramjet-controller/path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);
const epoxyPath = path.dirname(require.resolve("@mercuryworkshop/epoxy-transport"));

const app = express();
const server = http.createServer(app);

// Trust Render / reverse-proxy headers
app.set("trust proxy", 1);

// Allow Google Apps Script (script.googleusercontent.com) and localhost to talk to backend APIs
app.use(
  cors({
    origin: true,
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
    credentials: false,
  })
);

app.use(express.json({ limit: "4mb" }));

// Set cross-origin resource & framing policies so Google Apps Script can embed /scramjet-host.html
app.use((req, res, next) => {
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  // Do NOT block framing (Google Apps Script HtmlService hosts UI in an iframe)
  res.removeHeader("X-Frame-Options");
  next();
});

// Configure Wisp logging/options cleanly
if (wisp.options) {
  wisp.options.allow_udp_streams = false;
  wisp.options.allow_direct_ip = false;
}

// Serve Scramjet engine, controller, and Epoxy transport statically
app.use(
  "/scram",
  express.static(scramjetPath, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith(".wasm")) {
        res.setHeader("Content-Type", "application/wasm");
      }
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    },
  })
);

app.use(
  "/controller",
  express.static(controllerPath, {
    setHeaders: (res) => {
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    },
  })
);

app.use(
  "/epoxy",
  express.static(epoxyPath, {
    setHeaders: (res) => {
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    },
  })
);

// Health & discovery endpoint (used by Render & Google Apps Script UI)
app.get("/api/health", (req, res) => {
  const host = req.get("host");
  const proto = req.protocol === "https" || req.get("x-forwarded-proto") === "https" ? "https" : "http";
  const wsProto = proto === "https" ? "wss" : "ws";
  res.json({
    ok: true,
    service: "aether-agentic-backend",
    origin: `${proto}://${host}`,
    wispUrl: `${wsProto}://${host}/wisp/`,
    scramjetReady: true,
    providers: [
      { id: "google-ai", name: "Google AI Mode", mode: "anonymized-scramjet" },
      { id: "inception", name: "Inception Labs (Mercury)", mode: "anonymized-scramjet" },
      { id: "qwen", name: "Qwen Chat", mode: "anonymized-scramjet" },
      { id: "byo", name: "Bring Your Own", mode: "headless-scramjet" },
    ],
    timestamp: Date.now(),
  });
});

// Service Worker must be served with Service-Worker-Allowed: /
app.get("/sw.js", (req, res) => {
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Service-Worker-Allowed", "/");
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(path.join(__dirname, "public", "sw.js"));
});

// Serve frontend & scramjet-host static files
app.use(
  express.static(path.join(__dirname, "public"), {
    setHeaders: (res) => {
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    },
  })
);

// Fallback for SPA navigation inside standalone mode (not catching /~/ proxy prefixes)
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Handle Wisp WebSocket upgrades at /wisp/
server.on("upgrade", (req, socket, head) => {
  try {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (pathname === "/wisp/" || pathname === "/wisp") {
      req.url = "/wisp/";
      wisp.routeRequest(req, socket, head);
    } else {
      socket.destroy();
    }
  } catch {
    socket.destroy();
  }
});

const PORT = Number(process.env.PORT || 3000);
server.listen(PORT, "0.0.0.0", () => {
  console.log(`[Aether Backend] Listening on http://localhost:${PORT}`);
  console.log(`[Aether Backend] Wisp WebSocket endpoint: ws://localhost:${PORT}/wisp/`);
  console.log(`[Aether Backend] Scramjet host bridge: http://localhost:${PORT}/scramjet-host.html`);
});
