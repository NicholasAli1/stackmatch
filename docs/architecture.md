# StackMatch Architecture

## VM Topology (Tailscale)

- VM1 PostgreSQL: `100.103.211.55` (`admin`)
- VM2 RabbitMQ: `100.108.41.105` (`soliman`)
- VM3 Frontend: `100.97.132.87` (`frontend`) on port `7012`
- VM4 Backend: `100.100.165.5` (`ubuntu`)
- VM5 Integration: `100.100.165.6` (`vboxuser`)

## Data Flow

1. Browser calls frontend HTTP endpoint.
2. Frontend publishes queue message (`register/login/match/message/interview/analytics`).
3. Backend consumes message, writes to PostgreSQL as needed, replies via RabbitMQ `replyTo`.
4. Backend emits `integration_events` event for cross-service coordination.
5. Integration consumes events and may enqueue analytics refresh jobs.

## Queue Operation Mapping

- `register_queue`
  - `candidate_register`
  - `employer_register`
- `login_queue`
  - `candidate_login`
  - `employer_login`
- `match_queue`
  - `candidate_profile_upsert`
  - `employer_role_create`
  - `swipe`
- `message_queue`
  - `message_create`
- `interview_queue`
  - `interview_schedule`
- `analytics_queue`
  - `analytics_process`
  - `ingest_event`

## Control Plane

Ansible runs from VM1 (`~/playbooks`) and starts/updates all services using SSH keys in `~/.ssh/id_rsa`.
