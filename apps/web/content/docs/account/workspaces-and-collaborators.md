A **workspace** groups projects. Everyone has a personal workspace. On the paid plans (and on Pay as you go after a paid plan) you can create more, and on Scale and Team you can invite people into them as Admins, Developers or Viewers.

## Plan limits

<!-- facts:plan-limits -->

"Extra workspaces" is in addition to your personal workspace. The seat limit counts Admins and Developers, members and invitations not yet accepted. Viewers are free, up to 50 per workspace.

## Creating and organising

Create a workspace from **Workspaces**. Names can be 1 to 60 characters. Move a project into a workspace from the project's settings. On Free, creating a workspace is refused with "New workspaces are available on the Pro plan and higher."

## Inviting people

On Scale and Team, open the workspace, enter an email and pick a role. They get an email with a link that's valid for **7 days** that says which role they're joining as. If email can't be sent, you get the link to share yourself.

The invitation only works for the email it was sent to: the person must sign in (or sign up) with that email to accept. You can withdraw an invitation before it's accepted. You can invite up to 10 people a minute.

## Roles

| Action | Owner | Admin | Developer | Viewer |
| --- | --- | --- | --- | --- |
| Open projects, the preview and history | Yes | Yes | Yes | Yes |
| Edit files, use the AI agent, run Check project | Yes | Yes | Yes | No |
| Run backends in the Console, push to GitHub/GitLab | Yes | Yes | Yes | No |
| Publish, unpublish, deploy, connect a domain | Yes | Yes | No | No |
| See and change secret keys | Yes | Yes | No | No |
| Project rules and badge, rename the workspace | Yes | Yes | No | No |
| Invite, remove and change Developers and Viewers | Yes | Yes | No | No |
| Make someone an Admin, or change an Admin | Yes | No | No | No |
| Move or delete projects, delete the workspace | Yes | No | No | No |

Change someone's role from the workspace's members list; it takes effect straight away. Nobody can change their own role. Admins deploy with the owner's connected Vercel, Netlify or Railway account. An action your role doesn't allow is refused with a message saying who can do it.

Invitations sent before roles existed, and people who joined as "collaborators", are Developers.

## Who pays

- The **owner's plan** provides the workspaces and seats.
- Each person's own plan, payments and account settings stay theirs: nobody in a workspace can see or change another person's billing.
- **Agent tasks and Console runs are charged to whoever starts them**, from their own credit. Credit isn't shared between members.
- Projects always stay stored under the owner's account.

## When access ends

Anyone can leave a workspace; the owner can remove anyone, and an Admin can remove Developers and Viewers. The owner can't leave their own workspace (delete it instead). If the owner moves to a plan without seats, or closes their account, everyone else loses access to the workspace's projects straight away. Pending invitations stop working too.
