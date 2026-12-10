# GroupFlow

**Project Title:** Designing and Implementing a Course-Project Coordination Platform for Student Group Work

## Team Members

- Shuang Wu — GitHub: @swu-lang
- Weiye Liu — GitHub: @redbudthu

## Project Overview

GroupFlow is a lightweight web application designed to help university students coordinate short-term group projects. It brings task assignments, progress tracking, blockers, decisions, and shared resources into a single workspace, making responsibilities and project status easier to understand.

GroupFlow uses project-based sign-in rather than requiring a separate platform-wide account. Team members can be added and assigned work before they activate an account. This allows a group to organize tasks and track progress even when some members choose not to use the application directly. Members who want to participate can activate their access through a personal invitation link.

## Key Features

- **Task management:** Create tasks, assign a single owner, set deadlines, and track progress through Home and Task Board. Deleted tasks can be restored.
- **Blocker tracking:** Record who a task is waiting on and what is needed. A task can have multiple dependencies, each tracked and resolved independently.
- **Flexible member management:** Add or remove members in Project Settings. When a member leaves, their tasks can be reassigned, dependencies involving them remain visible as Unassigned, and their names remain on previous decisions to preserve the record.
- **Decisions and shared resources:** Record decisions, identify the members involved, and attach an image or text file or an external link. Where Things Live provides a place for shared resources.
- **Member perspectives:** Viewing as lets members view a teammate's workspace without changing their data. Editing is limited to the signed-in member's own view.
- **Activity history:** Review project changes, including task updates, blockers, membership changes, decisions, and resources.
- **Project access and navigation:** Share Project copies a project link, and Recent Projects provides shortcuts to projects opened in the current browser. Start Over deletes a project after confirmation.

## Lightweight Access and Privacy

GroupFlow is designed to keep participation simple while supporting basic privacy and access controls:

- Members set passwords when activating their personal invitations. Passwords are stored as salted hashes, and the server enforces editing permissions.
- Viewing as provides read-only access to other members' perspectives.
- Sessions expire after 30 minutes of inactivity, and Sign out ends the current session.
- Clear History removes the Recent Projects list from the current browser, which is useful on shared computers. It does not delete projects or their data.
- A shared project link provides a way to open the project; it does not activate a member account or grant editing rights.

## Technology Stack

- **Frontend:** HTML, CSS, and JavaScript (no frontend build step)
- **Backend:** Python 3.12, FastAPI, SQLAlchemy, and Alembic
- **Database:** PostgreSQL 16
- **Development environment:** Docker Desktop and Docker Compose v2

## Getting Started

Install Docker Desktop with Docker Compose v2. Internet access is required for the initial image build.

From the project root, run:

```sh
cp .env.example .env
docker compose up --build -d --wait
```

Docker Compose starts PostgreSQL and applies the Alembic migrations automatically. No manual database initialization is required.

- **Application:** http://localhost:8000/
- **Health check:** http://localhost:8000/api/health
- **API documentation:** http://localhost:8000/docs

`.env.example` contains local development defaults. Keep `.env` out of version control. If port 8000 is unavailable, change `APP_PORT` in `.env`.

To stop the application while retaining stored data:

```sh
docker compose down
```

To rebuild after making code changes:

```sh
docker compose up --build -d --wait
```

## Basic Usage

1. On the Welcome page, select **Create New Project**. Enter the project name, deadline, creator name, and password. Additional members and optional demo data can be added during setup.
2. In **Project Settings**, add members and assign tasks without requiring them to register. Use **Copy Invite Link** when a member wants to activate their account.
3. Use **Home** and **Task Board** to assign tasks, monitor progress, and manage blockers. Deleted tasks can be recovered from **Deleted Tasks**.
4. Use **Decisions** to record agreements and related files or links. Add shared resources under **Where Things Live**, and review changes in **Activity History**.
5. Use **Viewing as** to inspect another member's perspective in read-only mode.
6. Use **Share Project** to copy the project link. **Recent Projects** lists projects visited in the current browser, and **Clear History** removes that local list.
7. **Back to Projects** returns to Welcome without deleting data. **Start Over** permanently deletes the current project after confirmation.

**Note:** Save the project link to make it easy to return from another browser or device. GroupFlow uses project-based accounts rather than a central account directory.

## Data Storage and Sessions

Project data is stored in PostgreSQL. Decision attachments are stored in a persistent Docker volume; the database stores their metadata. The volumes are `postgres_data` and `uploads_data`. Do not commit local uploads or database files.

Sessions expire after 30 minutes of inactivity and have a maximum lifetime of seven days. Tabs in the same browser share the session for a given project. For simultaneous testing with different members, use separate browser profiles.

Member passwords use salted scrypt hashes. Session cookies are HttpOnly and SameSite, with Secure enabled over HTTPS. Invitation links are specific to individual members and are used for account activation.

## Project Structure

```text
frontend/
  index.html              Page structure
  css/style.css           Styles
  js/api.js               API requests and response adapters
  js/app.js               Page logic and interactions
backend/
  app/                    FastAPI routes, models, and business logic
  alembic/                Database migrations
  alembic.ini             Alembic configuration
  requirements.txt        Python dependencies
compose.yaml              Application and database services
Dockerfile                Application image
.env.example              Example environment configuration
README.md                 Setup and usage instructions
original-prototype/       The original HTML prototype from Phase 3
```

## Database Notes

Migrations are applied automatically at startup. To check whether the database schema matches the application models:

```sh
docker compose exec app alembic check
```

For older local projects whose members are still Pending, an invitation link can be generated with:

```sh
docker compose exec app python -m app.member_invite MEMBER_ID
```

This utility is for Pending members only; it does not reset passwords for active members. Keep generated invitation links private.

To run without Docker, install `backend/requirements.txt` in a Python 3.12 virtual environment and configure a PostgreSQL database in `.env`. From `backend/`, run `alembic upgrade head`, followed by `uvicorn app.main:app --reload --host 127.0.0.1 --port 8000`.
