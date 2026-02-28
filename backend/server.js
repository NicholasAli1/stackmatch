"use strict";

require("dotenv").config();

const express = require("express");
const bcrypt = require("bcryptjs");
const { pool, parseCommaList, parseJsonInput } = require("./db");
const { QUEUES, connectRabbit, consume, publish } = require("./rabbit");

const app = express();
const port = Number(process.env.PORT || 7020);
const rabbitUrl = process.env.RABBITMQ_URL || "amqp://admin:admin123@100.108.41.105:5672";

app.get("/health", (_req, res) => {
  res.json({ service: "backend", status: "ok", ts: new Date().toISOString() });
});

function toInt(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toBool(value) {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return value.toLowerCase() === "true";
  }
  return Boolean(value);
}

async function logEvent(eventType, payload, status = "processed") {
  await pool.query(
    `
      INSERT INTO event_log (event_type, payload, status)
      VALUES ($1, $2::jsonb, $3)
    `,
    [eventType, JSON.stringify(payload), status]
  );
}

function emitIntegrationEvent(type, payload) {
  publish(QUEUES.integrationEvents, {
    type,
    payload,
    emittedAt: new Date().toISOString()
  });
}

async function handleRegister(payload) {
  if (payload.operation === "candidate_register") {
    if (!payload.email || !payload.password) {
      return { ok: false, error: "email and password are required" };
    }

    const passwordHash = await bcrypt.hash(payload.password, 10);

    const insertResult = await pool.query(
      `
        INSERT INTO users (name, email, password_hash)
        VALUES ($1, $2, $3)
        RETURNING id, name, email, created_at
      `,
      [payload.name || "Unnamed Candidate", payload.email, passwordHash]
    );

    const user = insertResult.rows[0];

    await logEvent("candidate_registered", { userId: user.id, email: user.email });
    emitIntegrationEvent("candidate_registered", user);

    return { ok: true, role: "candidate", user };
  }

  if (payload.operation === "employer_register") {
    if (!payload.email || !payload.password) {
      return { ok: false, error: "email and password are required" };
    }

    const passwordHash = await bcrypt.hash(payload.password, 10);

    const insertResult = await pool.query(
      `
        INSERT INTO employers (company_name, email, password_hash)
        VALUES ($1, $2, $3)
        RETURNING id, company_name, email, created_at
      `,
      [payload.companyName || "Unnamed Company", payload.email, passwordHash]
    );

    const employer = insertResult.rows[0];

    await logEvent("employer_registered", { employerId: employer.id, email: employer.email });
    emitIntegrationEvent("employer_registered", employer);

    return { ok: true, role: "employer", employer };
  }

  return { ok: false, error: `unsupported register operation: ${payload.operation}` };
}

async function handleLogin(payload) {
  if (!["candidate_login", "employer_login"].includes(payload.operation)) {
    return { ok: false, error: `unsupported login operation: ${payload.operation}` };
  }

  if (!payload.email || !payload.password) {
    return { ok: false, error: "email and password are required" };
  }

  const isEmployer = payload.operation === "employer_login";

  const table = isEmployer ? "employers" : "users";
  const entityName = isEmployer ? "employer" : "candidate";

  const queryResult = await pool.query(
    `
      SELECT id, email, password_hash
      FROM ${table}
      WHERE email = $1
      LIMIT 1
    `,
    [payload.email]
  );

  if (queryResult.rowCount === 0) {
    await logEvent("login_failed", { role: entityName, email: payload.email }, "failed");
    return { ok: false, error: "invalid credentials" };
  }

  const account = queryResult.rows[0];
  const passwordOk = await bcrypt.compare(payload.password, account.password_hash);

  if (!passwordOk) {
    await logEvent("login_failed", { role: entityName, email: payload.email }, "failed");
    return { ok: false, error: "invalid credentials" };
  }

  await logEvent("login_success", { role: entityName, id: account.id, email: account.email });
  emitIntegrationEvent("login_success", { role: entityName, id: account.id, email: account.email });

  return {
    ok: true,
    role: entityName,
    accountId: account.id,
    email: account.email
  };
}

function hasSkillOverlap(candidateSkills, requiredSkills) {
  if (!candidateSkills.length || !requiredSkills.length) {
    return true;
  }

  const candidateSet = new Set(candidateSkills.map((skill) => skill.toLowerCase()));
  return requiredSkills.some((skill) => candidateSet.has(skill.toLowerCase()));
}

async function handleMatch(payload) {
  if (payload.operation === "candidate_profile_upsert") {
    const userId = toInt(payload.userId);
    if (!userId) {
      return { ok: false, error: "userId is required" };
    }

    const profileResult = await pool.query(
      `
        INSERT INTO candidate_profiles (user_id, headline, skills, years_experience, preferences)
        VALUES ($1, $2, $3, $4, $5::jsonb)
        ON CONFLICT (user_id)
        DO UPDATE SET
          headline = EXCLUDED.headline,
          skills = EXCLUDED.skills,
          years_experience = EXCLUDED.years_experience,
          preferences = EXCLUDED.preferences,
          updated_at = NOW()
        RETURNING id, user_id, headline, skills, years_experience, preferences, updated_at
      `,
      [
        userId,
        payload.headline || "",
        parseCommaList(payload.skills),
        toInt(payload.yearsExperience) || 0,
        JSON.stringify(parseJsonInput(payload.preferences, {}))
      ]
    );

    const profile = profileResult.rows[0];

    await logEvent("candidate_profile_upserted", { profileId: profile.id, userId: profile.user_id });
    emitIntegrationEvent("candidate_profile_upserted", profile);

    return { ok: true, profile };
  }

  if (payload.operation === "employer_role_create") {
    const employerId = toInt(payload.employerId);
    if (!employerId) {
      return { ok: false, error: "employerId is required" };
    }

    const roleResult = await pool.query(
      `
        INSERT INTO employer_roles (employer_id, title, required_skills, criteria)
        VALUES ($1, $2, $3, $4::jsonb)
        RETURNING id, employer_id, title, required_skills, criteria, created_at
      `,
      [
        employerId,
        payload.title || "Untitled Role",
        parseCommaList(payload.requiredSkills),
        JSON.stringify(parseJsonInput(payload.criteria, {}))
      ]
    );

    const role = roleResult.rows[0];

    await logEvent("employer_role_created", { roleId: role.id, employerId: role.employer_id });
    emitIntegrationEvent("employer_role_created", role);

    return { ok: true, role };
  }

  if (payload.operation === "swipe") {
    const candidateId = toInt(payload.candidateId);
    const employerRoleId = toInt(payload.employerRoleId);

    if (!candidateId || !employerRoleId) {
      return { ok: false, error: "candidateId and employerRoleId are required" };
    }

    const preferencesMutual = toBool(payload.candidateLikes) && toBool(payload.employerLikes);

    const detailsResult = await pool.query(
      `
        SELECT
          cp.skills AS candidate_skills,
          er.required_skills AS role_skills,
          er.employer_id
        FROM employer_roles er
        LEFT JOIN candidate_profiles cp ON cp.user_id = $1
        WHERE er.id = $2
        LIMIT 1
      `,
      [candidateId, employerRoleId]
    );

    if (detailsResult.rowCount === 0) {
      return { ok: false, error: "role not found" };
    }

    const details = detailsResult.rows[0];
    const compatible = hasSkillOverlap(details.candidate_skills || [], details.role_skills || []);

    if (!(preferencesMutual && compatible)) {
      await logEvent("swipe_no_match", {
        candidateId,
        employerRoleId,
        preferencesMutual,
        compatible
      });

      return {
        ok: true,
        matched: false,
        reason: "preferences not mutual or skills not compatible"
      };
    }

    const matchResult = await pool.query(
      `
        INSERT INTO matches (candidate_id, employer_role_id)
        VALUES ($1, $2)
        ON CONFLICT (candidate_id, employer_role_id)
        DO UPDATE SET matched_at = NOW()
        RETURNING id, candidate_id, employer_role_id, matched_at
      `,
      [candidateId, employerRoleId]
    );

    const match = matchResult.rows[0];
    const matchPayload = { ...match, employerId: details.employer_id };

    await logEvent("match_created", { matchId: match.id, candidateId, employerRoleId });
    emitIntegrationEvent("match_created", matchPayload);

    return { ok: true, matched: true, match: matchPayload };
  }

  return { ok: false, error: `unsupported match operation: ${payload.operation}` };
}

async function handleMessage(payload) {
  if (payload.operation !== "message_create") {
    return { ok: false, error: `unsupported message operation: ${payload.operation}` };
  }

  const matchId = toInt(payload.matchId);
  const senderId = toInt(payload.senderId);

  if (!matchId || !senderId || !payload.body) {
    return { ok: false, error: "matchId, senderId, and body are required" };
  }

  const messageResult = await pool.query(
    `
      INSERT INTO messages (match_id, sender_type, sender_id, body)
      VALUES ($1, $2, $3, $4)
      RETURNING id, match_id, sender_type, sender_id, body, created_at
    `,
    [matchId, payload.senderType || "candidate", senderId, payload.body]
  );

  const message = messageResult.rows[0];

  await logEvent("message_created", { messageId: message.id, matchId: message.match_id });
  emitIntegrationEvent("message_created", message);

  return { ok: true, message };
}

async function handleInterview(payload) {
  if (payload.operation !== "interview_schedule") {
    return { ok: false, error: `unsupported interview operation: ${payload.operation}` };
  }

  const matchId = toInt(payload.matchId);

  if (!matchId || !payload.scheduledAt) {
    return { ok: false, error: "matchId and scheduledAt are required" };
  }

  const interviewResult = await pool.query(
    `
      INSERT INTO interviews (match_id, scheduled_at, status, notes)
      VALUES ($1, $2::timestamp, 'scheduled', $3)
      RETURNING id, match_id, scheduled_at, status, notes, created_at
    `,
    [matchId, payload.scheduledAt, payload.notes || null]
  );

  const interview = interviewResult.rows[0];

  await logEvent("interview_scheduled", { interviewId: interview.id, matchId: interview.match_id });
  emitIntegrationEvent("interview_scheduled", interview);

  return { ok: true, interview };
}

async function upsertMetric(employerId, metricName, metricValue, metadata = {}) {
  await pool.query(
    `
      INSERT INTO employer_analytics (employer_id, metric_name, metric_value, metadata)
      VALUES ($1, $2, $3, $4::jsonb)
    `,
    [employerId, metricName, metricValue, JSON.stringify(metadata)]
  );
}

async function handleAnalytics(payload) {
  if (payload.operation !== "analytics_process" && payload.operation !== "ingest_event") {
    return { ok: false, error: `unsupported analytics operation: ${payload.operation}` };
  }

  const employerId = toInt(payload.employerId);
  if (!employerId) {
    return { ok: false, error: "employerId is required" };
  }

  const statsResult = await pool.query(
    `
      SELECT
        COUNT(DISTINCT er.id) AS roles_total,
        COUNT(DISTINCT m.id) AS matches_total,
        COUNT(DISTINCT i.id) AS interviews_total
      FROM employers e
      LEFT JOIN employer_roles er ON er.employer_id = e.id
      LEFT JOIN matches m ON m.employer_role_id = er.id
      LEFT JOIN interviews i ON i.match_id = m.id
      WHERE e.id = $1
      GROUP BY e.id
    `,
    [employerId]
  );

  const stats = statsResult.rows[0] || {
    roles_total: "0",
    matches_total: "0",
    interviews_total: "0"
  };

  const metrics = {
    roles_total: Number(stats.roles_total),
    matches_total: Number(stats.matches_total),
    interviews_total: Number(stats.interviews_total)
  };

  await Promise.all([
    upsertMetric(employerId, "roles_total", metrics.roles_total, { source: "analytics_process" }),
    upsertMetric(employerId, "matches_total", metrics.matches_total, { source: "analytics_process" }),
    upsertMetric(employerId, "interviews_total", metrics.interviews_total, { source: "analytics_process" })
  ]);

  await logEvent("analytics_processed", { employerId, metrics });
  emitIntegrationEvent("analytics_processed", { employerId, metrics });

  return { ok: true, employerId, metrics };
}

function withPgErrorHandling(handler) {
  return async (payload) => {
    try {
      return await handler(payload);
    } catch (err) {
      if (err.code === "23505") {
        return { ok: false, error: "duplicate value violates unique constraint" };
      }
      throw err;
    }
  };
}

async function startConsumers() {
  await consume(QUEUES.register, withPgErrorHandling(handleRegister));
  await consume(QUEUES.login, withPgErrorHandling(handleLogin));
  await consume(QUEUES.match, withPgErrorHandling(handleMatch));
  await consume(QUEUES.message, withPgErrorHandling(handleMessage));
  await consume(QUEUES.interview, withPgErrorHandling(handleInterview));
  await consume(QUEUES.analytics, withPgErrorHandling(handleAnalytics));
}

async function start() {
  await pool.query("SELECT 1");
  await connectRabbit(rabbitUrl);
  await startConsumers();

  app.listen(port, () => {
    console.log(`StackMatch backend listening on port ${port}`);
  });
}

start().catch((err) => {
  console.error("Failed to start backend:", err);
  process.exit(1);
});
