"use strict";

require("dotenv").config();

const express = require("express");
const amqp = require("amqplib");
const { QUEUES, queueOptions } = require("../shared/queues");

const app = express();
const port = Number(process.env.PORT || 7030);
const rabbitUrl = process.env.RABBITMQ_URL || "amqp://admin:admin123@100.108.41.105:5672";

const recentEvents = [];
const maxEvents = 100;

function addRecentEvent(event) {
  recentEvents.unshift(event);
  if (recentEvents.length > maxEvents) {
    recentEvents.pop();
  }
}

async function startRabbitBridge() {
  const connection = await amqp.connect(rabbitUrl);
  const channel = await connection.createChannel();

  await Promise.all(
    Object.values(QUEUES).map((queueName) =>
      channel.assertQueue(queueName, queueOptions)
    )
  );

  await channel.consume(QUEUES.integrationEvents, async (msg) => {
    if (!msg) {
      return;
    }

    try {
      const event = JSON.parse(msg.content.toString());
      addRecentEvent(event);

      const employerId = event.payload?.employerId || event.payload?.employer_id || null;
      const shouldTriggerAnalytics = [
        "employer_role_created",
        "match_created",
        "interview_scheduled"
      ].includes(event.type);

      if (shouldTriggerAnalytics && employerId) {
        channel.sendToQueue(
          QUEUES.analytics,
          Buffer.from(
            JSON.stringify({
              operation: "ingest_event",
              employerId: Number(employerId),
              sourceEvent: event.type,
              sourceTs: event.emittedAt
            })
          ),
          { contentType: "application/json" }
        );
      }

      channel.ack(msg);
    } catch (err) {
      console.error("Integration event handling error:", err);
      channel.nack(msg, false, false);
    }
  });

  return { connection, channel };
}

app.get("/health", (_req, res) => {
  res.json({ service: "integration", status: "ok", ts: new Date().toISOString() });
});

app.get("/events", (_req, res) => {
  res.json({ ok: true, events: recentEvents });
});

async function start() {
  await startRabbitBridge();
  app.listen(port, () => {
    console.log(`StackMatch integration listening on port ${port}`);
  });
}

start().catch((err) => {
  console.error("Failed to start integration service:", err);
  process.exit(1);
});
