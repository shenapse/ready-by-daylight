Last updated: 23 December 2026

This policy explains what Ready by Daylight ("the site") stores about you and why. The site is an unofficial fan project run by its operator, whom you can reach through the [contact page]({{contact}}).

## 1. If you only browse or craft builds

You do not need an account, and your builds are not sent to the site.

- **Human check:** Cloudflare Turnstile checks that you are not a bot. Cloudflare receives your IP address and technical data about your browser. After the check, a cookie lets you in for four hours.
- **Limits against abuse:** to count requests, the site stores a keyed hash of your IP address, not the address itself. These counters are deleted after about two hours, once the site receives further requests.
- **Your browser:** your language, display settings, build draft and recently opened rulesets are kept in your browser's local storage. You can clear them there at any time.
- **Build Sheet images:** a Build Sheet PNG contains the build itself, so that it can be opened again. Anyone you give the image to can read it.
- **Reports:** if you report content, the site stores what you wrote, the same kind of IP hash (to refuse duplicates) and, if you are logged in, your account. Reports are kept as a record of moderation.

## 2. If you log in with Discord

The site stores:

- your Discord ID, username, display name and avatar reference;
- when your Discord account was created, whether its e-mail address is verified, whether it uses two-factor authentication and whether it is a bot or system account. These decide which features you can use;
- the time of the last confirmation with Discord.

Discord also sends your e-mail address, but **the site does not store it**, nor Discord's access tokens. If you verify a server for an organization, only the ID and name of that one server and your permission there are stored, not your list of servers.

Other people can see your name and avatar where you work together, such as in an organization's member list. Avatars are loaded from Discord, which then receives the viewer's IP address.

## 3. If you create or publish content

- **Content:** projects, rulesets, temporary events, organization applications (with the evidence you submit) and invitations are stored to provide the service. What you publish is visible to visitors.
- **GitHub sync:** the site stores your GitHub username, the connected repository, and synced files and commit messages. The list of repositories you can access and your GitHub user ID are kept for 30 minutes. GitHub access tokens are not stored.
- **MCP connections:** the site stores the name of the connection, its access and its last use, and only a hash of its token. An app that you connect can read the project you choose. What it does with that data is governed by its own provider's policy.
- **Activity log:** important actions, such as publishing, membership changes and moderation, are recorded with the account that made them, to investigate abuse and mistakes.

## 4. Cookies

The site uses only cookies it needs to work. There is no advertising and no analytics.

| Cookie | Purpose | Lifetime |
|---|---|---|
| `rbd_human` | Remembers the human check | 4 hours |
| `rbd_session` | Keeps you logged in | 7 days |
| `rbd_oauth_state` | Protects the login with Discord | 10 minutes |
| `rbd_github_state` | Protects the connection with GitHub | 10 minutes |

## 5. Who receives data

The site runs on Cloudflare, which stores and processes the data for it and may do so outside your country. Discord and GitHub receive data when you use them to log in or connect. Data is not sold. It is passed to others only when the law requires it.

## 6. How long data is kept

- Temporary events are deleted automatically some time after they end; the event shows the date.
- Personal projects that were not used for 180 days become inactive and are deleted 30 days later.
- Other account data is kept until you delete your account.

## 7. Deleting your account

You can delete your account on the **Organizers** page under **Account and data**. This deletes your profile, server checks, personal projects, temporary events, MCP connections and memberships. Stored files follow, usually within a few hours.

- Rulesets, projects and files that belong to an organization stay, without your name.
- The activity log and reports stay, but no longer point to your Discord account. Free text that people wrote in them stays as written.
- An organization's owner has to transfer the ownership first.
- A suspended account cannot delete itself, because that would lift the suspension. Contact the operator instead.

Copies in backups disappear when the backups expire.

## 8. Your rights and contact

Depending on where you live, you may have the right to see, correct, export or delete your data, or to object to its use. Use the [contact page]({{contact}}). It is public, so do not write personal information there; ask for a private way to continue.

## 9. Changes

Changes to this policy are published on this page with a new date.
