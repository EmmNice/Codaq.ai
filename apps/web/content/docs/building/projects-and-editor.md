## Projects

A project holds your app's files and their history. Create one by sending a prompt from Home, from **Projects**, by [importing code](/docs/publishing/import) or from a template on the Codaq home page.

| Limit | Value |
| --- | --- |
| Projects per account | 10 on Free, 200 on any other plan |
| Files per project | 200 |
| Size of one file | 200 KB |
| Size of a project | 2 MB |

Saves that go over a limit are refused with `TOO_MANY_FILES`, `FILE_TOO_LARGE` or `PROJECT_TOO_LARGE`. Large assets such as videos belong on external storage.

## The workspace screen

- **Agent panel** (left): the conversation, the plan, each step of a running task, the credit used, Stop, and Restore points.
- **Preview**: the web app, running in your browser in an isolated frame. Switch between desktop, tablet and phone widths, and reload.
- **Code**: the file tree and an editor. Your edits save automatically ("Saved" in the top bar).
- **Console**: run a backend server; see [Running backends in the Console](/docs/building/running-code).
- **Top bar**: Download as ZIP, Report a problem, and Publish (or Republish), which opens Codaq Cloud: Publishing, Your cloud (deploys and environment variables) and Database.

The preview builds React apps from `src/main.jsx` or `src/App.jsx` (TypeScript works too) and loads npm packages in the browser. Plain HTML projects are shown as written, with their local CSS and JavaScript. Files that the app never imports, such as a `server/` folder, aren't part of the preview.

## Versions and restore

Every change by the agent and every restore creates a numbered version. Next to earlier messages in the agent panel, **Restore** puts the project back to that point. Restoring doesn't delete anything: it saves the old files as a new version, so you can restore forward again.

If two people (or two tabs) edit at once, a save based on an older version is refused with `VERSION_CONFLICT` rather than overwriting the newer one. Reload to get the latest files.

## Your code is yours

**Download as ZIP** gives you the current files. **Settings → Data & privacy → Export your projects** downloads every project at once. You can host the code anywhere.

## Deleting a project

From the project's settings. Deleting takes its published app offline, deletes its database and environment variables, and removes its files. It can't be undone. Only the owner can delete a project.
