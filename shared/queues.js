"use strict";

const QUEUES = Object.freeze({
  register: "register_queue",
  login: "login_queue",
  match: "match_queue",
  message: "message_queue",
  interview: "interview_queue",
  analytics: "analytics_queue",
  integrationEvents: "integration_events"
});

module.exports = {
  QUEUES,
  queueOptions: { durable: false }
};
