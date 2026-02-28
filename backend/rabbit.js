"use strict";

const amqp = require("amqplib");
const { QUEUES, queueOptions } = require("../shared/queues");

let connection;
let channel;

async function connectRabbit(rabbitUrl) {
  if (channel) {
    return channel;
  }

  connection = await amqp.connect(rabbitUrl);
  connection.on("error", (err) => {
    console.error("RabbitMQ connection error:", err.message);
  });

  connection.on("close", () => {
    console.error("RabbitMQ connection closed");
    channel = undefined;
    connection = undefined;
  });

  channel = await connection.createChannel();
  await channel.prefetch(15);

  await Promise.all(
    Object.values(QUEUES).map((queueName) =>
      channel.assertQueue(queueName, queueOptions)
    )
  );

  return channel;
}

async function consume(queueName, handler) {
  if (!channel) {
    throw new Error("RabbitMQ channel not initialized");
  }

  await channel.consume(queueName, async (msg) => {
    if (!msg) {
      return;
    }

    try {
      const payload = JSON.parse(msg.content.toString());
      const result = await handler(payload, msg.properties);
      respond(msg, result);
      channel.ack(msg);
    } catch (err) {
      console.error(`Error handling ${queueName}:`, err);
      respond(msg, { ok: false, error: err.message });
      channel.nack(msg, false, false);
    }
  });
}

function respond(msg, payload) {
  if (!msg.properties.replyTo) {
    return;
  }

  channel.sendToQueue(msg.properties.replyTo, Buffer.from(JSON.stringify(payload)), {
    contentType: "application/json",
    correlationId: msg.properties.correlationId
  });
}

function publish(queueName, payload) {
  if (!channel) {
    throw new Error("RabbitMQ channel not initialized");
  }

  channel.sendToQueue(queueName, Buffer.from(JSON.stringify(payload)), {
    contentType: "application/json"
  });
}

module.exports = {
  QUEUES,
  connectRabbit,
  consume,
  publish
};
