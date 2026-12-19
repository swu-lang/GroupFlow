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

## Technology Stack

- **Frontend:** HTML, CSS, and JavaScript (no frontend build step)
- **Backend:** Python 3.12, FastAPI, SQLAlchemy, and Alembic
- **Database:** PostgreSQL 16
- **Development environment:** Docker Desktop 4.26.1 and Docker Compose v2.23.3 (tested on macOS, Apple Silicon)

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

## Screenshots and Demo Video

**Recorded demo:** https://drive.google.com/file/d/1zLxk6Qgzn6UEY73QWxBR7Sq21OPBswGN/view?usp=sharing

### Home

![GroupFlow Home dashboard](screenshots/home.png)

### Team Members and Project Settings

![GroupFlow team members in Project Settings](screenshots/team-members.png)

### Task Board

![GroupFlow Task Board](screenshots/task-board.png)

### Blocker Tracking

![Task with multiple blocker dependencies](screenshots/blocker-tracking.png)

### Decisions

![GroupFlow Decisions page](screenshots/decisions.png)

## Demo Task and Expected Result

**Scenario:** A four-member student team coordinates an HCI course project.

1. Select **Create New Project**, enter a project name, deadline, creator name, and password, then create the project.
2. In **Project Settings** (gear icon), add Sam, Emma, and Alex. New members can remain **Pending** while tasks are assigned.
3. Open **Task Board** and use **Add a task** to assign Project Proposal to Alice, Frontend Development to Sam, UI Design to Emma, and Backend Development to Alex.
4. Use **Start** and **Mark done** to update task status. Mark Frontend Development **Blocked**, add separate dependencies on Emma and Alex, and resolve the dependencies individually.
5. On **Home**, check progress and attention items; use **Where things live** for a shared link and **Decisions** to save a team decision. Expand **Activity History** to view changes.
6. Try adding a task without an owner to see the validation message. Delete an example task, open **Deleted Tasks**, and select **Restore**. Select a teammate under **Viewing as** to see the read-only workspace.
7. Select **Back to Projects** to find the project in **Recent Projects**.

**Expected result:** The project, member assignments, task status changes, blockers, and decision are saved and reflected in the interface. Required-field validation prevents saving a task without an owner, deleted tasks can be restored, and Viewing as does not permit editing another member's workspace.

## Reproducibility Test

- **Tester:** Jikuan Wang (classmate from another team)
- **Test date:** 2026-12-18
- **Test procedure:** The tester followed the README setup and run instructions on a different computer and reproduced the workflow shown in the demo video.
- **Result:** The tester successfully ran GroupFlow and completed all demonstrated operations, achieving the expected result.
- **Problems found and fixes:** No issues were reported during the test, so no fixes were required.

## Known Problems

- No known blocking issues in the demonstrated workflow.
- Automatic email or push notifications are not implemented; project invitations are shared via copied links.
- **Recent Projects** is stored in the current browser. A project link is needed to return from a different browser or device.

## Evaluation Materials

The [evaluation report](evaluation/GroupFlow_Evaluation_Materials.pdf) contains the usability-testing tasks, research question, methods, observations, results, and heuristic evaluation findings.

**Usability testing:** Three graduate students from outside our team completed three tasks using the interactive prototype:

1. Identify which teammate is waiting on a specified member and what they need.
2. Create and assign presentation slides to a teammate.
3. Report a blocker and identify the teammate and information needed.

Participants completed the tasks in a moderated think-aloud session. The evaluation included task-completion observations, errors, Single Ease Question (SEQ) ratings, and System Usability Scale (SUS) responses. The independent completion rates were **33%, 100%, and 67%**, respectively; average SEQ scores were **5.0, 5.7, and 6.0** out of 7, and the average SUS score was **61.7/100**.

**Findings:** Task assignment was straightforward, but participants had more difficulty discovering the member-view selector and distinguishing task ownership from blocker dependencies. In response, we made the member selector more visible, clarified blocker form labels, and improved access to task creation. The report also documents our heuristic evaluation against Nielsen's heuristics and the resulting interface changes.

## Credits

- **AI tools:** Claude assisted with heuristic evaluation, prototype design and part of code development. AI-assisted outputs were reviewed by the team.
- **Dependencies:** Python dependencies are listed in [`backend/requirements.txt`](backend/requirements.txt). The application uses FastAPI, SQLAlchemy, Alembic, and PostgreSQL.
