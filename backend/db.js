"use strict";

const { Pool } = require("pg");

const pool = new Pool({
  host: process.env.DB_HOST || "100.103.211.55",
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME || "admin",
  user: process.env.DB_USER || "admin",
  password: process.env.DB_PASSWORD || "admin"
});

function parseCommaList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value !== "string") {
    return [];
  }
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseJsonInput(value, fallback = {}) {
  if (!value) {
    return fallback;
  }
  if (typeof value === "object") {
    return value;
  }

  try {
    return JSON.parse(value);
  } catch (_err) {
    return fallback;
  }
}

module.exports = {
  parseCommaList,
  parseJsonInput,
  pool
};
