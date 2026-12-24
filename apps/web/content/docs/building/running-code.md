The **Console** tab runs your app's backend server in a private container, so you can try your API while you build. The web preview doesn't need it.

## What it can run

Codaq looks for a backend in `server/`, `backend/`, `api/`, then the project root:

| Language | How it's found | Install | Start |
| --- | --- | --- | --- |
| Python | `main.py`, `app.py`, `server.py`, `app/main.py` or `src/main.py` | `pip install -r requirements.txt` | FastAPI with uvicorn, Flask with `flask run`, otherwise `python <file>` |
| Node.js | A server framework in `package.json` (Express, Fastify, Koa, Hono, NestJS) or a `start` script | `npm install` | `npm start`, or `node` with `index.js`, `server.js`, `src/index.js` or `app.js` |
| Go | `go.mod` | `go mod download` | `go run .` |

Your server must listen on `0.0.0.0` and the port in the `PORT` environment variable (8080). Your project's environment variables are available to it. If nothing is found you'll see "No backend to run. Codaq can run Python (FastAPI, Flask), Node (Express, Fastify) and Go servers."

## Time limits

- A run stops after **5 minutes** with no preview requests and the editor closed.
- A single run lasts at most **30 minutes**.
- One run at a time per account.
- Daily running time, reset at 00:00 UTC:

| Free | Pay as you go | Plus | Scale | Team |
| --- | --- | --- | --- | --- |
| 15 min | 180 min | 180 min | 600 min | 1,440 min |

When the daily time is used up: "You've used today's N minutes of running time."

## What it costs

Runs are charged per started minute (at least 1 minute) from your credit; see the rates in [Credits and how usage is charged](/docs/billing/credits-and-usage#workspace-runs-images-and-databases). Starting a run sets aside credit for its longest possible length; when it ends you're charged for the minutes used and the rest is returned. You need at least $0.10 of credit to start one.

## Opening the running app

While a run is active, **Open app** opens the running server in a new tab. It works only for you (a cookie set by the link) and only while the run is active.
