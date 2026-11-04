Bring an existing project into Codaq from GitHub, GitLab or a ZIP file on the **Import** page. Import is available on every plan.

## From GitHub or GitLab

1. Public repositories import without connecting anything. For private repositories, or to pick from a list of yours, select **Connect GitHub** or **Connect GitLab** and sign in. On GitHub you choose which repositories Codaq can use (see [Working on GitHub and GitLab repositories](/docs/publishing/github-and-gitlab#connect)). Accounts connected earlier with a token keep working for imports.
2. On **Import**, choose the repository (and optionally a branch or tag) and a project name.

Bitbucket isn't supported. A plain import is a copy; to have Codaq push changes back and open pull requests, see [Working on GitHub and GitLab repositories](/docs/publishing/github-and-gitlab).

## From a ZIP

Choose a ZIP of your project on the Import page.

## What gets imported

Only files that fit Codaq's [project limits](/docs/building/projects-and-editor#projects) (200 files, 200 KB per file, 2 MB in total) are imported. Codaq skips dependencies and build output (such as `node_modules`), binary files, and `.env` files with secrets, and tells you what it skipped.

| Limit | Value |
| --- | --- |
| Archive size | 30 MB zipped |
| Entries in the archive (GitHub and GitLab) | 20,000 |
| GitHub and GitLab imports | 20 per hour |

## Common errors

| Message | What to do |
| --- | --- |
| This repository is too large to import (over 30 MB zipped). | Import a smaller part, or remove large files from the repository. |
| Downloading from GitHub (or GitLab) timed out. | Large repositories may be too big; try again or upload a ZIP. |
| This GitLab repository is empty. | Push code first. |
| GitLab refused the download. | Wait a few minutes, or upload a ZIP. (When GitLab blocks the archive, Codaq reads the files through GitLab's API instead, up to 240 files.) |
| The token was rejected / repository not found | Check the token's access and scopes, and the repository name. |

Imported projects count toward your project limit (10 on Free, 200 otherwise).
