"use strict";

require("dotenv").config();

const express = require("express");
const path = require("path");
const { connectRabbit, request, QUEUES } = require("./lib/rabbit");

const app = express();
const port = Number(process.env.PORT || 7012);
const rabbitUrl = process.env.RABBITMQ_URL || "amqp://admin:admin123@100.108.41.105:5672";
const requestTimeoutMs = Number(process.env.REQUEST_TIMEOUT_MS || 8000);

const publicDir = path.join(__dirname, "public");

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(publicDir));

function toBoolean(value) {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return value.toLowerCase() === "true";
  }
  return Boolean(value);
}

const pageRoutes = [
  "index",
  "register",
  "login",
  "profile",
  "swipe",
  "messages",
  "interviews",
  "analytics",
  "about"
];

app.get("/", (_req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

for (const page of pageRoutes.slice(1)) {
  app.get(`/${page}`, (_req, res) => {
    res.sendFile(path.join(publicDir, `${page}.html`));
  });
}

app.get("/health", (_req, res) => {
  res.json({ service: "frontend", status: "ok", ts: new Date().toISOString() });
});

app.post("/api/register", async (req, res) => {
  const { role, name, companyName, email, password } = req.body;
  const operation = role === "employer" ? "employer_register" : "candidate_register";

  const payload = {
    operation,
    name,
    companyName,
    email,
    password
  };

  try {
    const result = await request(QUEUES.register, payload, requestTimeoutMs);
    res.status(result.ok ? 201 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/login", async (req, res) => {
  const { role, email, password } = req.body;

  try {
    const result = await request(
      QUEUES.login,
      {
        operation: role === "employer" ? "employer_login" : "candidate_login",
        email,
        password
      },
      requestTimeoutMs
    );

    res.status(result.ok ? 200 : 401).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/profile", async (req, res) => {
  const { userId, headline, skills, yearsExperience, preferences } = req.body;

  try {
    const result = await request(
      QUEUES.match,
      {
        operation: "candidate_profile_upsert",
        userId: Number(userId),
        headline,
        skills,
        yearsExperience: Number(yearsExperience || 0),
        preferences
      },
      requestTimeoutMs
    );

    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/roles", async (req, res) => {
  const { employerId, title, requiredSkills, criteria } = req.body;

  try {
    const result = await request(
      QUEUES.match,
      {
        operation: "employer_role_create",
        employerId: Number(employerId),
        title,
        requiredSkills,
        criteria
      },
      requestTimeoutMs
    );

    res.status(result.ok ? 201 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/swipe", async (req, res) => {
  const { candidateId, employerRoleId, candidateLikes, employerLikes } = req.body;

  try {
    const result = await request(
      QUEUES.match,
      {
        operation: "swipe",
        candidateId: Number(candidateId),
        employerRoleId: Number(employerRoleId),
        candidateLikes: toBoolean(candidateLikes),
        employerLikes: toBoolean(employerLikes)
      },
      requestTimeoutMs
    );

    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/messages", async (req, res) => {
  const { matchId, senderType, senderId, body } = req.body;

  try {
    const result = await request(
      QUEUES.message,
      {
        operation: "message_create",
        matchId: Number(matchId),
        senderType,
        senderId: Number(senderId),
        body
      },
      requestTimeoutMs
    );

    res.status(result.ok ? 201 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/interviews", async (req, res) => {
  const { matchId, scheduledAt, notes } = req.body;

  try {
    const result = await request(
      QUEUES.interview,
      {
        operation: "interview_schedule",
        matchId: Number(matchId),
        scheduledAt,
        notes
      },
      requestTimeoutMs
    );

    res.status(result.ok ? 201 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/analytics/run", async (req, res) => {
  const { employerId } = req.body;

  try {
    const result = await request(
      QUEUES.analytics,
      {
        operation: "analytics_process",
        employerId: Number(employerId)
      },
      requestTimeoutMs
    );

    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

async function start() {
  await connectRabbit(rabbitUrl);
  app.listen(port, () => {
    console.log(`StackMatch frontend listening on port ${port}`);
  });
}

start().catch((err) => {
  console.error("Failed to start frontend:", err);
  process.exit(1);
});
