# Bright Future Academy: school portal

Parents see their children's results and pay school fees from their phone. Teachers enter CA and exam scores for their own classes. The school office publishes results, raises fee invoices, sees what's outstanding, texts reminders and posts announcements.

Built from the Codaq **school-portal** template (module versions in `codaq.kit.json`).

## Who sees what

Everyone signs in with their phone number and a texted code. There are no shared passwords.

| Person | How the portal knows them | What they can do |
|---|---|---|
| Parent | Their number is on a student's record (`student_guardians`) | See their own children's **published** results, fee balances and announcements; pay fees |
| Teacher | Their number is assigned to a class (`teacher_classes`) | Enter scores for those classes until results are published |
| School office | `ADMIN_PHONES` | Everything: students, teachers, publishing, fees, reminders, announcements |

Every rule is checked on the server for every request. A parent can't open another family's child by changing a link.

## What's inside

| Part | Where |
|---|---|
| Classes, subjects, teachers, students, parents' numbers, fees | `src/data/school.js` (seeded on first start) |
| School name, current term, CA/exam maximums | `src/config.js` |
| Grading scale (WAEC-style A1 to F9) | `shared/grades.js` |
| Parent, teacher and office pages | `src/pages/` |
| API server | `server/index.js`, `server/school/` |

Fees are whole kobo (₦185,000 = `18500000`). Part payments are allowed; bank-teller payments can be recorded by the office with their reference (each reference is recorded once).

## Try it

Demo mode has two classes; JSS 1A's results are published. Sign in with code **123456** as:

- parent **0803 333 3333** (two children)
- teacher **0801 111 1111** (JSS 1A)
- school office **0800 000 0000**

## Run the server

```bash
cd server && npm install && npm start     # http://localhost:8080
```

Set `API_URL` in `src/config.js` and `CORS_ORIGINS` on the server.

## Go live checklist

1. Put the real classes, students and parents' numbers in `src/data/school.js` before the first start, or add them with `POST /api/admin/students`.
2. `ADMIN_PHONES` (proprietor, bursar), `OTP_SECRET`.
3. `BACHS_SECRET_KEY` (your `sk_sandbox_` key first). In Bachs, add the webhook `https://<api>/api/payments/webhooks/bachs` and store its signing secret as `BACHS_WEBHOOK_SECRET`. Then the `sk_live_` key and `PAYMENTS_MODE=live`.
4. SMS: `NOTIFY_PROVIDER=termii`, `TERMII_API_KEY`, `TERMII_SENDER_ID`, `APP_NAME`.
5. A managed database (Codaq's, or `DATABASE_URL`) with backups: this is children's personal data. Only collect what the school needs.
