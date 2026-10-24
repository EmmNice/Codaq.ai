When an app needs to store data, the agent can give the project its own managed database: Amazon Aurora DSQL, which is PostgreSQL-compatible and serverless.

## How it's set up

Ask for something that needs storage ("save bookings in a database") and the agent may choose **Setting up your database**. It takes 20 to 60 seconds. The agent then:

- creates the database for this project only;
- adds a small helper at `server/db.js` and the `pg` package;
- sets the connection details as environment variables, including a secret, `CODAQ_DB_SECRET`, that only your app holds.

Your app exchanges that secret for a short-lived (15-minute) database password through Codaq, so no long-lived database password exists. The app can only use its own `app` schema.

## Limits

| Free | Pay as you go | Pro | Scale | Team |
| --- | --- | --- | --- | --- |
| 1 | 10 | 10 | 25 | 50 |

## Cost

Databases are charged from your credit once a day, for the previous day's use: compute (measured in DPUs) and storage (per GB-month, prorated). An idle database costs only its storage, which is very little for small apps. See [the rate table](/docs/billing/credits-and-usage#workspace-runs-images-and-databases). If your balance can't cover a day's charge, what it can cover is taken and the rest isn't charged.

## Deleting

Deleting the project deletes its database and its data permanently. Closing your account deletes all your databases when the account is permanently deleted.
