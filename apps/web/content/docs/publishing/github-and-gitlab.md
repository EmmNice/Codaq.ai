Connect GitHub or GitLab and Codaq can work on your repositories: it imports the code, the agent makes the changes you ask for, then pushes them to its own branch and opens a pull request (a merge request on GitLab) for you to review.

## Connect

1. Open **Import** (or Settings → Connected accounts) and select **Connect GitHub** or **Connect GitLab**.
2. Sign in on GitHub or GitLab. On GitHub, choose which repositories Codaq can use. You can change the list at any time with **Choose repositories**.

Codaq never asks for a password or a pasted token. Accounts connected earlier with a token still import, but must sign in to let Codaq push.

## Work on a repository

In a new, empty project, select **Work on a GitHub or GitLab repository** in the chat and pick one. Codaq brings in the code and links the project to the repository.

Ask for changes as usual. When the agent's checks pass, it asks to push (in autonomous mode it doesn't ask), then:

- commits to its own branch, `codaq/<project-name>`, never to `main`,
- opens a pull request with a title and a description of what changed, or updates the one it already opened.

The repository name and a **PR #** link show at the top of the editor. **Push** there sends the current files at any time. Nothing is merged without you, and Codaq never rewrites history.

## What's pushed

Files you or the agent changed, added or deleted since the last import or push. Files Codaq didn't import (images, very large files) are never touched.
