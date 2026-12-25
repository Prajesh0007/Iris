# Iris

Iris is a React and FastAPI workspace for classes, timed exams and asynchronous interviews. Teachers publish questions and review responses. Students see open assessments and work for their classes. Administrators approve accounts and look after the installation.

## Development

Use Python 3.13 with venv (or uv to provision it), Node.js 22 or 24 and a dedicated MySQL or MariaDB database. Create the database with utf8mb4 and give the application account schema and data permissions on it. Make a backup before upgrading. Set DB_HOST, DB_PORT, DB_USER, DB_PASSWORD and DB_NAME in backend/.env or the process environment. A local DB_SOCKET and matching operating system account can replace password authentication.

Run these commands from the repository root.

```sh
npm run install:all
npm run dev
```

The API runs in backend/.venv with Uvicorn, Pydantic, SQLAlchemy pooling and PyMySQL. The backend npm scripts wrap Python for convenience. Node dependencies in backend/package.json support only the integration tests. To run just the API, change into backend, run `sh setup.sh` and then `.venv/bin/python server.py`. Existing bcrypt hashes, opaque sessions and table names remain compatible.

The frontend uses Vite on port 5173. The API listens on loopback port 3001. Set PORT and BACKEND_URL together when changing this. The server initializes its schema before accepting requests. A signed-out GET to /api/exams should return 401. A newly registered local student sees an empty catalog until an approved teacher publishes an assessment.

## Access

Register with the student form. New passwords need at least 12 characters and at most 72 UTF-8 bytes. Public registration cannot grant a teacher role. Production requires approval for students too. Set REQUIRE_STUDENT_APPROVAL=true to use the same rule locally.

An administrator must verify the identity of the actual registrant and their institutional role independently. Iris does not send verification email. Run one of the following with the same database configuration as the API, replacing the sample address. Approval invalidates existing sessions. Sign in again with the assigned role.

```sh
npm run approve --prefix backend -- teacher person@example.org
npm run approve --prefix backend -- student person@example.org
```

On this cloud development machine the local database owner can use the socket while MariaDB is running.

```sh
DB_SOCKET=/workspace/.iris-db/db.sock DB_USER="$(whoami)" DB_NAME=Iris npm run approve --prefix backend -- teacher person@example.org
```

Teachers manage their own assessments and results. Classes, attendance, library resources, notices, assignments and calendar administration are shared by trusted teachers in one institution. Use separate databases for separate institutions.

## Assessment workflow

1. Optionally create a class using student emails.
2. Publish an exam or interview to that class or to all students. An opening date controls when students can begin. Duration starts on the first attempt.
3. Students have one attempt. The server saves answers, enforces the deadline and finalizes expired attempts from the last saved responses. Manage shows participation and an answer key. Archiving removes new access while active attempts can finish.
   Unsaved changes can be recovered when you reload and resume in the same browser tab, if browser storage is available. When Iris reports a newer saved version, reload and review any differences. The deadline still applies to server saves.
4. Multiple choice is scored on the server. Written answers and code are graded manually under Results. Publish points and feedback there. The print action supports saving a report as PDF.

There is no server-side execution of student code, AI interviewer, camera monitoring or simulated browser lockdown. Google sign-in uses Google Identity Services and verified credentials. Users without a working password or linked Google identity need administrator-assisted account recovery.

Teachers can also set exam conditions. All of them are optional.

| Condition | What it does |
| --- | --- |
| Closing time | Nobody can start after it, and running attempts end at it. |
| Access code | Students type it to start. Iris stores only a hash, so a forgotten code has to be replaced. |
| Hide scores | Students see "Awaiting release" until the teacher releases the results. |
| Record leaving the page | Iris counts how often the exam page is hidden and for how long. Students are told before they start. It cannot see what was opened instead, so treat it as a prompt for a conversation and not as proof. |

**View test** shows any paper as students see it, whether it is a draft, open, closed or archived. Everything can be tried and nothing is saved. The builder has the same view for a paper that is still being written.

A **practice test** has no timer and no limit on tries. Students see the right answers at once, and nothing counts towards a grade. Written and code answers are left for the student to check.

**Extra time and second attempts** under Manage changes one paper for one student: more minutes, also while they are working, a later time to start, or another attempt. The first result stays readable, but only the new one counts.

Questions can be saved to a private **question bank**, copied from a spreadsheet, and given a **marking guide** whose parts add up to the marks. **Programs that look alike** under Scores and questions compares the structure of code answers, so renamed variables do not hide a match. It points out pairs and never changes a mark.

**Scores and questions** under Manage shows the spread of scores and the average for each question. Results and attendance download as CSV.

**Number** questions accept a margin, **matching** and **ordering** questions can give marks for each right part, and every question can have a picture. Text between dollar signs, such as `$x^2$`, is drawn as a formula.

**Questions for each student** gives everyone a random set from a longer paper. The set follows from the attempt, so it stays the same after a reload. Every question must be worth the same points.

**Correct this answer** under Manage changes a wrong key after students have sat the paper and marks every submission again. Marks a teacher gave stay. Students can ask for one **re-check** of each published result.

## Classroom tools

- **Overview** is a board each person arranges: drag, resize, add and remove cards, then save. Every move also has a button. The layout is kept with the account.
- **Attendance** records Present, Late, Absent or Excused for each student and period. Opening a saved period loads its roll for correction. The attendance rate counts late as attended and leaves out excused sessions. Rates below 75% are marked.
- **Assignments** can be graded with a score and feedback. An assignment can be deleted until someone hands in work.
- **Library** resources can be grouped by topic. **Notices** can be normal, important or urgent.
- **Calendar** combines events, assignment deadlines and exam openings in one month view.
- **Notebook** is private to each person. Notes can be revised as cards that turn over.
- **Notifications** tell students about new work, grades, released results and absences, and teachers about submissions. Open pages check for new ones every 45 seconds.
- **Classes** can have a join code for students, and can be shared with other teachers. Colleagues who share a class can change its work and mark each other's exams set for it.
- **Timetable** shows each week by class, period and room.
- **Leave** is asked for on the Attendance page and covers all of a student's classes on those days. Any teacher of one of them can answer. Approval turns absences into excused sessions, before and after.
- **Questions and answers** sit beside each assignment, resource and class.
- **Grades** is a table of every mark in a class for teachers, and a report card for each semester for students. The final grade weighs exams, assignments and attendance. Work set for all students is not part of one class's grade.
- **Reminders** arrive in the 24 hours before an assignment is due or an exam opens. Iris looks for them once an hour while anyone has it open, so a day when nobody opens Iris has none.
- **Alerts** on a phone or computer are turned on under Account and work while Iris is closed. They carry no text: the browser asks Iris what is new. The signing key is made by Iris and kept in its database.
- **Account** changes the password, lists signed-in devices, signs them out and sets the light or dark theme.

Every teacher sees all classes and can take attendance. Only the teacher who created a class, notice, resource, assignment or event can change or delete it, and only they grade its work. Suspending that teacher opens their items to the others, and an administrator can hand all their work to a colleague.

These tools use tables that are added separately. See "Turning on the campus tools" in [ADMINISTRATION.md](ADMINISTRATION.md). Until then Iris keeps working and hides them.

- **Check-in** shows a code that changes every ten seconds for students to scan with their phone camera. It fills in the roll, which the teacher still saves. A code works for up to 30 seconds, so a student could still send it to a friend: look at the count.
- **Polls** ask a class one question. Students see the totals after answering, and nobody sees who chose what.
- **Project groups** hand in once and share a mark. **Comments** can be pinned to a handed-in picture or PDF.
- **New semester** copies a class with its timetable, weights and teachers, without marks or work.
- Lists show everything current and the latest 30 that are over (200 for results). **Show older** and the search box reach the rest.

### Privacy, security and languages
**Two-step sign-in** (Account, or Security for administrators) asks for a code from an authenticator app. Eight backup codes work once each. An administrator can turn it off for someone who lost both. If the only administrator does, delete their row from `two_step` in the database. Accounts with two-step sign-in can't use Google sign-in.

**The administrator's address is not a secret**, so it has several locks. The server checks the role on every administrator request, administrators must turn on two-step sign-in before anything else opens, and any change needs a password given in the last 15 minutes. Their sessions end after two hours, and sign-ins are written to the activity log. Locally, set `REQUIRE_ADMIN_TWO_STEP=true` to require two-step sign-in as production does.

**Your data** downloads everything Iris holds about a person as one JSON file. **Remove my account** asks an administrator. Approving deletes the name, email, photo, notes, messages, files and written answers, and leaves marks and attendance as "Former student". It can't be undone.

**Parents** are invited by an administrator, from the student's row under Accounts. They read that student's results, attendance and assignments and change nothing. They see held results only after release.

**Languages** are Hindi, Tamil and Telugu, in `frontend/src/locales`. In a list, `{}` stands for a number or name and `(s)` for a plural ending. `npm run test:translations --prefix backend` lists every text that still needs a translation. Emails, alerts shown while Iris is closed, spreadsheet headings and what people write are not translated. Have a speaker check the wording.

**Deleting and submitting** need the button held down until it fills, so a slip does nothing. Space and Enter work too, and screen readers get a question instead.

### Code questions and the compiler

A code question has a language, optional starting code and up to 20 tests. Students run their program as often as they like and check it against the sample tests. Hidden tests are never sent to students. They run when the teacher opens the answer and chooses **Run all tests**, so a student cannot fake a result, and the teacher still decides the marks.

Python (Pyodide), JavaScript, C and C++ (Clang) run in the browser, in `frontend/public/runner`. The runner is a sandboxed frame without an origin: programs in it cannot read Iris, use the signed-in session or reach the internet, and they stop after 10 seconds. The policies for it are in `vercel.json` and `nginx.conf`.

The first C or C++ program on a computer downloads the compiler, about 104 MB before compression. The browser then keeps it for a week. C++ programs can throw exceptions but not catch them, and very deep recursion stops earlier than on a desktop compiler.

Java needs a [Judge0](https://judge0.com) compiler service, hosted by you or bought. Student code in Java is sent to it. Set these on the backend and redeploy:

| Variable | Value |
| --- | --- |
| `JUDGE0_URL` | The service address, for example `https://judge0-ce.p.rapidapi.com` |
| `JUDGE0_KEY` | Its key, stored as a secret. Leave it out if the service has none |

Until then, students can write and hand in Java but not run it.

### Live interviews

A teacher schedules one student, adds a Google Meet, Zoom or Teams link, and both open the same room. It shows the current question, a timer and a shared code editor that one person holds at a time. Private notes stay with the teacher. The room is read every two seconds, so it needs no extra service.

### Photos

Each person adds one photo in **Account** and it appears wherever their name does. Only they, teachers of a class they are in and administrators can load it. Pictures are redrawn in the browser before they are sent, which makes them smaller and removes the location a phone stores in them.

## Upgrade and deployment

- Old sessions are invalid. Previously self-assigned teachers require approval. Production also requires approval for existing students. Rotate database credentials from earlier deployments and remove any obsolete secrets.
- The migration archives three known seed rows. Pre-upgrade exams without a trusted owner stay out of the catalog. Preserve their database backup and republish reviewed questions from the teacher interface. Legacy interview transcripts, separate grade records and proctor data are retained in the database but have no new UI. Finish any active legacy attempts before upgrading.
- Build the frontend with npm run build. Run backend/server.py from backend with its virtual environment. Use one persistent Uvicorn worker for expiry and rate limiting. Set NODE_ENV=production. The dedicated-host Nginx configuration serves HTTPS, rejects plaintext HTTP and overwrites X-Forwarded-Proto and X-Forwarded-For. Before running deploy-aws.sh, install Node 22 or 24 and place a valid certificate chain and private key at `/etc/iris/tls/fullchain.pem` and `/etc/iris/tls/privkey.pem`. Restrict private key permissions to root. The script replaces the default Nginx site and serves files from /var/www/iris. If an existing database account is in use, configure backend/.env before deployment. Keep the API port private.
- Session cookies are HttpOnly and SameSite Strict, secure in production, with an eight-hour expiry. Mutations require same-origin JSON and X-Iris set to 1. Registration allows five attempts per IP in 15 minutes. Login limits are 30 failed attempts per IP and eight per normalized email within 15 minutes. Authentication limits are shared through the database. General API throttles are process-local. Evaluate shared campus IP limits before large exams.
- File uploads are stored as data URLs with a 5 MB UI limit. Downloads are served as attachments. Plan malware scanning, backups, retention and load testing before accepting public uploads.

## Checks

```sh
npm run check --prefix frontend
npm run check --prefix backend
npm run build
npm test --prefix backend
npm run test:browser --prefix backend
```

`npm run test:unit`, `test:security`, `test:administration`, `test:migration`, `test:upgrade`, `test:campus`, `test:institute`, `test:screens`, `test:production`, `test:overload` and `test:compatibility` in backend cover the rest. Each suite uses its own port and temporary database, so a few can run at the same time. Set `IRIS_TEST_BUILD=1` to run the browser test against the production bundle with the headers from `vercel.json`.

For an Express upgrade, stop the old service before starting Uvicorn on the same port. The old Node server bundle is no longer used.

The integration tests need port 3198 and a test database user allowed to create and drop a temporary database. They use a random database name and remove it after the run. On the cloud development instance use the DB_SOCKET and DB_USER settings above with npm test --prefix backend.


The browser test starts an isolated API on 3199 and Vite on 5184. Install Chromium at /usr/bin/chromium or set CHROMIUM_PATH. Both test commands create and drop their own randomly named database. Use a local test database account with the necessary permissions. For dependency checks run npm audit at the root and in both subdirectories, then pip-audit against backend/requirements.txt.

### Google sign-in

Create a Google OAuth client of type **Web application** and add each frontend origin under **Authorized JavaScript origins**. Set `GOOGLE_CLIENT_ID` on the FastAPI service to that client ID. Include `https://iris-smoky-rho.vercel.app` if deploying to that origin. The Google Identity Services button appears when this setting is available. Google-only student accounts follow the same administrator approval policy as password accounts. Existing users sign in first and use **Account connections** to link Google. Teachers receive their role through administrator approval.

The frontend and `/api` need to share an origin. Configure the FastAPI service with the existing MariaDB/MySQL host, port, username, password and database. Apply the schema before accepting traffic. On a persistent service it is initialized at startup. For serverless deployment create the base schema explicitly with `cd backend && .venv/bin/python -c 'from db import migrate; migrate()'` before the first release. Later additions are applied as the application starts. Email is optional and described in ADMINISTRATION.md.

For a deployed instance, check `/api/health` before testing registration. A JSON 503 indicates missing database configuration, connectivity, or schema. Verify the Vercel backend has `DB_HOST`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME` set and can reach the database on `DB_PORT` (3306 by default). Apply the schema and redeploy. An HTML or plain-text response indicates the request has not returned an Iris API response. Check the matching deployment and function logs.

## Assessment workspace and demo

The Overview shows live assessments, agenda items, submissions and grades. The interface is deliberately minimal: white and pale sky, soft navy text, and one iris blue for main actions, links, selection, focus and data. Iris starts light on every device; dark, or matching the device, is a choice in Account. Amber and red appear only for warnings and problems. The colours of both themes are tokens at the top of `frontend/src/index.css`. Text is set in Atkinson Hyperlegible Next, which was drawn for readers with low vision and keeps letters such as I, l and 1 distinct. The Three.js scenes are decorative. `frontend/src/scene` holds the materials, the lens with its working shutter, the objects and how they are arranged, and `IrisScene.tsx` draws them. They load separately, stop drawing when nothing moves or when they are offscreen, and stay still when the device asks for reduced motion. Scroll effects are CSS scroll timelines in `experience.css`; a browser without them, or with reduced motion, shows the same content without the movement. The columns on the Overview are the person's own latest scores. BlurText, CountUp and TiltedCard come from React Bits, with their licences in `frontend/src/vendor/react-bits`. Charts are flat on purpose, because depth distorts values, and each one has a table view.

Teacher tools include drafts, editing before a first attempt, duplication, archiving, question ordering, tags and previews. Published questions are fixed after the first attempt. Exact short answers ignore case and surrounding spaces. Multiple answers can use exact matching or proportional credit for a selection containing only correct options. Wrong answers can carry an integer penalty and the final score cannot drop below zero. Written and coding questions still require teacher review.

The schema migration in `backend/schema.sql` adds indexed class memberships, ordered assessment questions, options, answer keys and attempt review flags. Options and keys cascade when a question is removed. Legacy exams retain their original question JSON and IDs so existing attempts can still be graded. Newly authored exams use the relational tables. Back up existing databases before running the upgrade. MySQL 8 or MariaDB with JSON_TABLE support is required.

For temporary local data, create a new database in MySQL Workbench.

```sql
CREATE DATABASE IF NOT EXISTS Iris_demo CHARACTER SET utf8mb4;
```

On Windows, open PowerShell in `backend`. Use the MySQL connection settings in `backend/.env` and override only the database name in this shell.

```powershell
$env:DB_NAME = "Iris_demo"
.\.venv\Scripts\python.exe demo_seed.py
.\.venv\Scripts\python.exe -m uvicorn app:app --reload --host 127.0.0.1 --port 3001
```

In a second terminal in `frontend`, run `npm.cmd ci` and `npm.cmd run dev`. Open `http://localhost:5173/` and verify `http://localhost:5173/api/health`. Port 3001 serves the API and reports its health endpoint at the root. If you need to change the backend port, also set `BACKEND_URL` in the frontend terminal before starting Vite.

The seed script prints the demo teacher and student credentials. It creates a class, attendance, resources, an assignment, an event, a notice, a draft assessment, published assessments, an interview, and a graded attempt. Running it again keeps the demo data. Use `.\.venv\Scripts\python.exe demo_seed.py --reset` only when you want to remove the demo data, then seed again. Restart the backend without the database override when returning to your regular local database.

## Database normalization and teacher administration (Windows)

The versioned migration in backend/normalization.py is run from db.migrate()
after the original schema. Back up the configured database and rehearse on a
restored copy before upgrading an installation. The migration retains existing
rows and original orphan identifiers in legacy_* columns. Unresolved audience
identifiers remain in class_key with a NULL foreign key, and cannot grant
student access. Existing legacy assessment and grading snapshots remain readable
where the current workflow supports them.

The local schema uses roles, indexed class memberships, normalized class,
department and year audience tables, correct-choice relations, per-question
attempt responses and review flags. MySQL foreign keys protect relationships
to users, classes, assessments, question options and assignment records.
Legacy JSON and text columns are kept for historical compatibility and older
consumers. Deployment migrations must be run explicitly on a backed-up
database before the Vercel serverless release. The health route checks the
normalization marker and representative normalized tables.

Teachers and students share the users table. Teacher access is granted by
an administrator after verifying the person's institutional identity.

From the project backend folder on Windows, register the account via the
Student form, then run:

    .\.venv\Scripts\python.exe role.py teacher teacher@example.org

The role command approves the account and revokes its existing sessions in a
transaction. The account then signs in using the Teacher selector and its
original password. To change the same account back to student:

    .\.venv\Scripts\python.exe role.py student teacher@example.org

Teacher registration is deliberately disabled. Google sign-in for a teacher
requires an already approved teacher account with its Google identity linked
through Account connections. Google OAuth configuration is separate from
database connectivity.

## Production readiness

The application uses the same MySQL database and PyMySQL runtime driver on
all hosts. When running remotely in production (including Vercel), the
backend requires TLS with server certificate and hostname verification.
For a private database CA, set DB_TLS_CA_FILE to an accessible certificate
file. DB_TLS=true also enables verified TLS in development. Local socket
and loopback connections keep their local connection behavior.

Vercel-mode authentication requires registration approval and issues Secure,
HttpOnly, SameSite session cookies. The deployed runtime must have the
configured database environment variables and the normalized migration must
be applied to the database before release. The public health endpoint checks
the migration version, not just the connection.

Persistent servers retain their background cleanup task. A serverless instance
finishes expired attempts, removes old sessions and adds any missing campus
tables as it starts, and reconciles expired attempts when an authorized student
or teacher opens the catalog, progress or results. Once a day the
schedule in vercel.json calls GET /api/internal/maintenance, which also sends the
reminders for the next 24 hours. Set CRON_SECRET (16 random characters or more) to
accept only calls with that bearer token. Without it the address still works, at most
six times an hour, because it only does work that is already due.
Each invocation processes up to 100 pending attempts.

The application exposes the current file upload limit through /api/config.
Vercel uses 3 MB raw files to keep the encoded JSON under its standard
function body limit. Persistent deployments retain 5 MB. Existing larger
stored attachments remain downloadable through streaming responses.

Local checks, from the project root:

    npm.cmd run check --prefix frontend
    npm.cmd run build
    npm.cmd run test:unit --prefix backend
    npm.cmd test --prefix backend
    npm.cmd run test:migration --prefix backend
    npm.cmd run test:production --prefix backend

Browser checks use an installed Chromium and isolated local databases.
Set CHROMIUM_PATH as needed. Run the development workflow with
npm.cmd run test:browser --prefix backend. After building, set
IRIS_TEST_BUILD=1 and repeat that command for the production bundle with
the frontend service's Vercel security headers applied by local preview.
The test harness rejects a nonlocal database endpoint and creates/drops
only its own uniquely named test databases.

The frontend Vercel service includes CSP, frame protection, referrer,
content-type, permissions and cross-origin opener response headers. Validate
these in the actual preview deployment before production. Live Google OAuth
requires separate provider configuration and should be checked there.


### TiDB Cloud Starter deployment

The Vercel TiDB Cloud integration (General framework) supplies TIDB_HOST,
TIDB_PORT, TIDB_USER, TIDB_PASSWORD and TIDB_DATABASE. Iris uses these
variables together when DB_HOST and DB_SOCKET are unset. Explicit MySQL DB_*
settings continue to work for local development. The TiDB connection requires
TLS with certificate and hostname verification, and defaults to port 4000.
An optional DB_TLS_CA_FILE can identify a trusted CA bundle on the runtime.
Never commit credentials or use production database credentials in the test
harness.

Create a fresh MySQL-compatible Starter database for production and a separate
empty database for preview or testing. Initialize the selected database
before deploying:

```sh
cd backend
npm run migrate
```

For a local administration shell targeting the hosted database, explicitly
set DB_HOST and DB_SOCKET to empty before loading the five TIDB_* values
through the operator's secure environment. Ensure the selected database is
the expected hosted database. Run the same migration command again to verify
idempotency. Use an appropriately authorized migration identity for DDL.
Verify /api/health on the resulting isolated preview and production after
release. Use npm run approve -- teacher teacher@example.org only after the
teacher has registered and their identity and access have been verified.

The migration uses Python JSON parsing and parameterized inserts rather than
JSON_TABLE. Assessment starts take an exclusive row lock so TiDB enforces
the same edit/start consistency. The hosted connection pool uses five slots
per instance, zero overflow, pre-ping and 180-second connection recycling.
Free-tier usage limits and quota exhaustion must be monitored.
