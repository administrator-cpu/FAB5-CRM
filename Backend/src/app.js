const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const compression = require("compression");
const morgan = require("morgan");
const cookieParser = require("cookie-parser");
const mongoSanitize = require("express-mongo-sanitize");
const helmet = require("helmet");
const crypto = require("crypto");
const http = require("http");

const logger = require("./utils/logger");
const { requestContext } = require("./utils/requestContext");
const AppError = require("./utils/AppError");
const { UPLOAD_DIR, FILES_ROUTE } = require("./config/storage");
const { globalLimiter } = require("./middlewares/rateLimiter");

const userRoutes = require("./routes/userRoutes");
const customerRoutes = require("./routes/customerRoutes");
const bulkConnectionRoutes = require("./routes/bulkConnection.routes");
const connectionRoutes = require("./routes/connectionRoutes");
const integrationRoutes = require("./routes/integration.routes");
const dashboardRoutes = require("./routes/dashboard.routes");
const InternalRoutes = require("./routes/internalBi.routes");
const salesTargetRoutes = require("./routes/salesTarget.routes");
const vendorMailRoutes = require("./routes/vendorMail.routes");
const maintenanceMailRoutes = require("./routes/maintenanceMail.routes");
const esignWebhookRoutes = require("./routes/esignWebhook.routes");
const ipJustificationRoutes = require("./routes/ipJustification.routes");

const app = express();
const server = http.createServer(app);

// ────────────── Allowed Origins ─────────────────────────
const allowedOrigins = [
  process.env.CLIENT_URL,
  "https://crm.fab5connect.com",
  "https://fab5connect.com",
  "http://localhost:5173",
  "https://fab-5-crm.vercel.app",
  "http://localhost:5174",
].filter(Boolean);

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }

  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Methods", "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With, Accept, x-request-id, token");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  next();
});

// ─────────── Initialize Socket.io ────────────────────────
const initSocket = require("./config/config.io");
const io = initSocket(server);

// ─────────── Trust Proxy (for secure cookies behind proxies) ────────────────
app.set('trust proxy', 1);

// ──────────────── Security Headers with Helmet ─────────────────────────────
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  crossOriginOpenerPolicy: { policy: "unsafe-none" },
  crossOriginEmbedderPolicy: false
}));

// ──────────────── CORS Configuration (Fallback for standard requests) ─────────────────────────────
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Not allowed by CORS"));
  },
  credentials: true
}));

app.options("*", cors());

// ──────────────── Response Compression ──────────────────────────────
// Gzip JSON / HTML responses (API payloads shrink ~10x); already-compressed types like PDFs are skipped.
app.use(compression());

// ──────────────── Cookie Parser, Rate Limit and Body Parsers ──────────────────────────────
// The limiter runs before the body parsers, so limited requests are refused before their body is read.
app.use(cookieParser());
app.use(globalLimiter);

// Bodies are parsed before authentication, so they stay small; only the admin bulk imports,
// which send whole spreadsheets as JSON, get a larger limit.
const LARGE_JSON_PATHS = ["/api/customers/bulk-commit", "/api/bulk-connections/bulk-commit"];
const jsonParser = express.json({ limit: "1mb" });
const largeJsonParser = express.json({ limit: "10mb" });
app.use((req, res, next) => (LARGE_JSON_PATHS.includes(req.path) ? largeJsonParser : jsonParser)(req, res, next));
app.use(express.urlencoded({ limit: "1mb", extended: true }));
app.use((req, res, next) => {
  req.requestId = crypto.randomUUID();
  res.setHeader("X-Request-ID", req.requestId);
  next();
});
// Every log line written while handling this request gets its route, IP, user and request id.
app.use(requestContext);

// ──────────────── Data Sanitization against NoSQL Injection ──────────────────────────────
app.use(
  mongoSanitize({
    onSanitize: ({ req, key }) => {
      logger.warn("Suspicious input sanitized", { key, path: req.path, ip: req.ip });
    },
  })
);

// ──────────────── HTTP Request Logging with Morgan ──────────────────────────────
// One line per request whose level and label show the outcome at a glance:
//   HTTP   ✓ OK      GET /api/dashboard -> 200 in 41 ms
//   WARN   ! FAILED  POST /api/users/login -> 401 in 12 ms      (the request was refused: 4xx)
//   ERROR  ✗ FAILED  POST /api/connection/…/esign -> 502 in 812 ms  (something broke: 5xx)
const requestOutcome = (status) => {
  if (status >= 500) return { level: "error", label: "✗ FAILED" };
  if (status >= 400) return { level: "warn", label: "! FAILED" };
  return { level: "http", label: "✓ OK" };
};
app.use(
  morgan((tokens, req, res) => {
    const status = Number(tokens.status(req, res)) || 0;
    const { level, label } = requestOutcome(status);
    return JSON.stringify({
      level,
      message: `${label}  ${tokens.method(req, res)} ${tokens.url(req, res)} -> ${status || "no response"} in ${tokens["response-time"](req, res)} ms`,
      ip: req.ip,
      user: req.user?.email,
      requestId: req.requestId,
      userAgent: req.get("user-agent"),
    });
  },
    {
      skip: (req) => req.path === "/health",
      stream: {
        write: (line) => {
          const { level, message, ...meta } = JSON.parse(line);
          logger.log(level, message, { ...meta, request: true });
        },
      },
    }
  )
);

// ──────────────── Locally Stored Documents ─────────────────────────────
if (UPLOAD_DIR) {
  app.use(FILES_ROUTE, express.static(UPLOAD_DIR, {
    index: false,
    dotfiles: "deny",
    redirect: false,
    maxAge: "7d",
    immutable: true,
  }));
}

// ──────────────── Routes ─────────────────────────────
app.use("/api/users", userRoutes);
app.use("/api/bulk-connections", bulkConnectionRoutes);
app.use("/api/connection", connectionRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/vendor-mails", vendorMailRoutes);
app.use("/api/maintenance-mails", maintenanceMailRoutes);
app.use("/api/crm", integrationRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/internal", InternalRoutes);
app.use("/api/sales-targets", salesTargetRoutes);
app.use("/api/esign", esignWebhookRoutes);
app.use("/api/ip-justification", ipJustificationRoutes);

// ──────────────── Health Check Endpoint ─────────────────────────────
app.get("/health", (req, res) => {
  const dbState = mongoose.connection.readyState === 1 ? "connected" : "disconnected";
  res.status(200).json({
    status: "ok",
    db: dbState,
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// ──────────────────────────── Test Route ─────────────────────────────
app.get("/", (req, res) => {
  res.json({ message: "API is running ✅" });
});

// ──────────────── 404 Handler ─────────────────────────────
app.use((req, res, next) => {
  next(new AppError(`Route ${req.originalUrl} not found`, 404));
});

// ──────────────── Global Error Handler ─────────────────────────────
app.use((err, req, res, next) => {
  const isDev = process.env.NODE_ENV === "development";

  if (err.name === "ValidationError") {
    const message = Object.values(err.errors).map(e => e.message).join(", ");
    return res.status(400).json({ success: false, message });
  }

  if (err.code === 11000) {
    const field = Object.keys(err.keyValue)[0];
    return res.status(409).json({
      success: false,
      message: `${field} already exists`,
    });
  }

  // "error" is the real reason; route, IP, user and request id come with it. Refused requests (4xx)
  // are warnings; only real breakages (5xx) are errors.
  const status = err.statusCode || 500;
  logger.log(status >= 500 ? "error" : "warn", `Request failed (${status})`, {
    error: err.message,
    method: req.method,
    path: req.originalUrl,
    ip: req.ip,
    user: req.user?.email,
    requestId: req.requestId,
    // Unexpected errors (not ones we raised on purpose) always get their stack trace.
    ...((isDev || !err.isOperational) && { stack: err.stack }),
  });

  const message = isDev
    ? err.message
    : err.isOperational
      ? err.message
      : "Something went wrong";

  res.status(err.statusCode || 500).json({
    success: false,
    message,
    ...(isDev && { stack: err.stack }),
  });
});

module.exports = { app, server, io };