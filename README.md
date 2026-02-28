# StackMatch

StackMatch is a bidirectional hiring platform that uses swipe-based matching between candidates and employers. This repository contains the core service scaffold and deployment automation for a 5-VM architecture connected by Tailscale.

## Repository Layout

- `frontend/` - Node.js/Express app on port `7012`, static pages + queue-backed API endpoints.
- `backend/` - Node.js/Express worker that consumes RabbitMQ queues and writes to PostgreSQL.
- `integration/` - Node.js/Express integration bridge that consumes integration events and fans out analytics triggers.
- `shared/` - queue names and queue options shared by services.
- `database/schema.sql` - PostgreSQL schema for all required StackMatch tables.
- `playbooks/inventory.ini` - Ansible inventory for VM1..VM5 over Tailscale.
- `playbooks/deploy.yml` - 5-play deployment script to start services with systemd/pm2.

## Required Queues

- `register_queue`
- `login_queue`
- `match_queue`
- `message_queue`
- `interview_queue`
- `analytics_queue`

Internal bridge queue used by this scaffold:

- `integration_events`

All queues are declared non-durable.

## Required Database Tables

`users`, `employers`, `candidate_profiles`, `employer_roles`, `matches`, `messages`, `interviews`, `event_log`, `employer_analytics`.

Apply schema:

```bash
psql -h 100.103.211.55 -U admin -d admin -f database/schema.sql
```

## Environment

Each service has a `.env.example` file. Copy to `.env` and adjust values if needed.

## Deploy with Ansible (from VM1 control node)

```bash
cd ~/playbooks
ansible-playbook -i inventory.ini deploy.yml
```

`deploy.yml` play order:

1. RabbitMQ (VM2) via `systemd`
2. PostgreSQL (VM1) via `systemd`
3. Frontend (VM3) via `pm2`
4. Backend (VM4) via `pm2`
5. Integration (VM5) via `pm2`

## Notes

- Frontend does not connect directly to PostgreSQL.
- Backend does not communicate directly with frontend.
- Inter-service communication runs through RabbitMQ over Tailscale addresses.
- Backend server path in `playbooks/deploy.yml` defaults to `/home/ubuntu/Capstone-Group-07/backend/server.js`; update if your VM4 path differs.
