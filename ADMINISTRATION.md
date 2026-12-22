# Iris account administration

## Roles

| Role | Access |
| --- | --- |
| Administrator | Account search and management, teacher invitations, approval, suspension, restoration, role changes between student and teacher, recent account audit history. |
| Teacher | Existing teacher workspace and assessment and class operations. |
| Student | Existing student workspace and assigned learning activities. |

The server enforces these roles independently of the frontend. Existing academic routes reject administrator sessions. Public registration only creates a student account. Admin privileges are assigned through the operator command, outside the public account flow.

## Initial setup

After reviewing and merging these changes, run the database migration once using the approved migration identity. This creates two tables, adds the administrator role, and adds an account suspension field without deleting existing records.

```powershell
cd backend
npm run migrate
```

Register a password-based student account through Iris using the actual administrator's verified institutional email. From a trusted operator environment connected to the correct database, run the one-time bootstrap command with that email:

```powershell
npm run approve -- admin administrator@example.org
```

The account's existing password is retained. Sign in through the **Admin** option. There is no publicly accessible administrator sign-up or default administrator password. Admin accounts use password sign-in. Keep the operator's database access private.

## How an educator creates an account

1. The administrator signs in, verifies the educator's institutional identity and opens **Invitations**.
2. Enter the teacher's email and create the invitation. Copy the private link and send it to the verified address through your trusted communication channel. Email delivery is manual because no mail provider is configured.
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
