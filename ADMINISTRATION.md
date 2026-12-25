# Iris account administration

## Roles

| Role | Access |
| --- | --- |
| Administrator | Usage overview, account search and management, teacher invitations, approval, suspension, restoration, role changes between student and teacher, password links, announcements, database update, recent account audit history. |
| Teacher | Existing teacher workspace and assessment and class operations. |
| Parent | Reads the results, attendance and assignments of the students an administrator linked. |
| Student | Existing student workspace and assigned learning activities. |

The server enforces these roles independently of the frontend. Existing academic routes reject administrator sessions. Public registration only creates a student account. The public sign-in shows Student and Teacher; administrators use the separate `/admin` sign-in. A student or teacher who visits `/admin` must sign out before using an administrator account. Admin privileges are created through the one-time setup key or assigned by an authorized operator, outside public registration.

## Initial setup

After reviewing and merging these changes, run the database migration once using the approved migration identity. This creates two tables, adds the administrator role, and adds an account suspension field without deleting existing records.

```powershell
cd backend
npm run migrate
```

Set `IRIS_ADMIN_SETUP_KEY` as a Production Secret environment variable in Vercel, then redeploy before using first-time setup. Generate a unique random value of at least 32 characters in a password manager and keep it private. This is an operator credential, not an invitation link.

After the database migration and deployment are complete, visit `https://<your-Iris-domain>/admin/setup`. Enter the key, your name, your verified institutional email and a new password. This creates the first administrator account. The setup endpoint closes permanently when an administrator exists, including across concurrent deployment instances. Visit `https://<your-Iris-domain>/admin` to sign in. Remove the setup secret from the Vercel project and redeploy after setup. [Vercel environment variables](https://vercel.com/docs/environment-variables/managing-environment-variables)

The setup form is disabled when the secret is absent or shorter than 32 characters, and the page says so. The secret is compared on the server, and the account password is stored as a bcrypt hash. The secret is never included in source files, URLs or responses. If an administrator already exists, use their account to access the dashboard.

## Many accounts at once

Under **Accounts**, tick people and choose **Approve selected** or **Suspend selected**. **Import people** creates approved accounts from spreadsheet cells and gives back one file with a private link for each person. The links are shown once, work once and last 7 days.

## When a teacher leaves

Under **Accounts**, choose **Hand over work** beside the teacher and type a colleague's email. Exams, interviews, classes, notices, resources and assignments move to the colleague, who can then mark and change them. This also works after the account is suspended. The teacher's private question bank is not moved.

## The campus tools and the database

Everything beyond the basic exams, classes and files needs extra tables. Iris adds them by itself the first time a new version starts. It only adds tables, never changes or deletes existing ones, and starting again is safe.

If the application's database account is not allowed to create tables, Iris keeps working without these tools and the administrator's Overview shows **Update database**. Run `npm run migrate` in backend with an identity that can create tables.

## Turning on email

Without a mail account, an administrator passes on password links and invitations by hand. With one, people can request their own password link from the sign-in page and invitations are emailed to teachers. Add these to the backend's Production environment and redeploy:

| Variable | Value |
| --- | --- |
| `SMTP_HOST` | The mail server, for example `smtp.gmail.com` |
| `SMTP_USER` | The account that sends the mail |
| `SMTP_PASSWORD` | Its password, stored as a secret. Gmail needs an app password. |
| `APP_URL` | The address people open Iris at, for example `https://iris-smoky-rho.vercel.app` |
| `SMTP_PORT` | Optional. 465 by default, or 587 for STARTTLS |
| `MAIL_FROM` | Optional. The sender shown, if it differs from `SMTP_USER` |

Connections are always encrypted, except to a mail relay on the same machine.

## Helping someone who forgot their password

If email is turned on, they can choose **Forgot your password?** on the sign-in page. The answer is the same whether or not the address has an account. Otherwise:

1. Check who is asking, using a contact you already trust.
2. Under **Accounts**, choose **Password link** next to their name and confirm.
3. Send them the link privately. It is shown once, works once, lasts 24 hours and needs their email address. A new link replaces the old one.

Changing the password signs out every device that was using the account. Links cannot be created for administrators. The action is recorded in the activity log without the link.

## How an educator creates an account

1. The administrator signs in, verifies the educator's institutional identity and opens **Invitations**.
2. Enter the teacher's email and create the invitation. Iris emails the link if email is turned on. Otherwise copy the private link and send it to the verified address through your trusted communication channel.
3. The teacher opens the link, enters the invited email address and chooses a password.
4. The teacher appears under **Accounts** as Pending. The administrator selects **Approve** and confirms.
5. The teacher signs in using the **Teacher** option and the password created in step 3.

Invitations expire in 72 hours, are bound to the email, can be revoked, and are single-use. Only a SHA-256 digest of the high-entropy token is stored. Pending teacher accounts cannot sign in. An already registered student can be promoted directly from Accounts after verification. Changes to account access revoke existing sessions. Administrators can suspend and restore non-admin accounts. Audit history records invitation creation, revocation and role/access changes.

## Verification and rollout

Run the existing test suite and the new administration integration test using an isolated local test database. The harness creates a random disposable schema.

```powershell
cd backend
npm run test:unit
npm run test:administration
npm test
```

The migration must succeed before deploying this updated backend to Vercel. Verify the hosted provider supports the migration, health route, invitation redemption, role isolation, account approval and session revocation in an isolated preview first. The migration is additive and does not seed demo educators, students or credentials.
