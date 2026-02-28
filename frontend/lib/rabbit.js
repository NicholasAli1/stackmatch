"use strict";

const amqp = require("amqplib");
const crypto = require("crypto");
const { QUEUES, queueOptions } = require("../../shared/queues");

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

  await Promise.all(
    Object.values(QUEUES).map((queueName) =>
      channel.assertQueue(queueName, queueOptions)
    )
  );

  return channel;
}

async function publish(queueName, payload) {
  if (!channel) {
    throw new Error("RabbitMQ channel is not initialized");
  }

  channel.sendToQueue(queueName, Buffer.from(JSON.stringify(payload)), {
    contentType: "application/json"
  });
}

async function request(queueName, payload, timeoutMs = 8000) {
  if (!channel) {
    throw new Error("RabbitMQ channel is not initialized");
  }

  const correlationId = crypto.randomUUID();
  const { queue: replyQueue } = await channel.assertQueue("", {
    exclusive: true,
    durable: false,
    autoDelete: true
  });

  return new Promise((resolve, reject) => {
    let consumerTag;

    const timeout = setTimeout(async () => {
      if (consumerTag) {
        await channel.cancel(consumerTag);
      }
      reject(new Error(`RabbitMQ request timeout for ${queueName}`));
    }, timeoutMs);

    channel
      .consume(
        replyQueue,
        async (msg) => {
          if (!msg) {
            return;
          }

          if (msg.properties.correlationId !== correlationId) {
            channel.ack(msg);
            return;
          }

          clearTimeout(timeout);

          const content = msg.content.toString();
          channel.ack(msg);
          await channel.cancel(consumerTag);

          try {
            resolve(JSON.parse(content));
          } catch (err) {
            reject(new Error(`Invalid JSON response: ${content}`));
          }
        },
        { noAck: false }
      )
      .then((consumeResult) => {
        consumerTag = consumeResult.consumerTag;

        channel.sendToQueue(queueName, Buffer.from(JSON.stringify(payload)), {
          correlationId,
          replyTo: replyQueue,
          contentType: "application/json"
        });
      })
      .catch((err) => {
        clearTimeout(timeout);
        reject(err);
      });
  });
}

async function closeRabbit() {
  if (channel) {
    await channel.close();
    channel = undefined;
  }
  if (connection) {
    await connection.close();
    connection = undefined;
  }
}

module.exports = {
  QUEUES,
  closeRabbit,
  connectRabbit,
  publish,
  request
};
