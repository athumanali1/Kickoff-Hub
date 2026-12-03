# Kickoff Hub Manual

Kickoff Hub helps organizers create and manage football and esports tournaments. This manual covers tournament setup, team links, viewer access, live rooms, and local development.

## Admin guide

### 1. Create an admin account

Register or sign in to access your tournaments. Tournament data and viewer links are associated with the signed-in admin account.

### 2. Create a tournament and add teams

Create a tournament, enter its name, choose a format, and add the participating teams. Team names must be unique within a tournament.

### 3. Choose a format

- **League:** Teams play one another in a league table. Choose one or two legs and record results to calculate standings.
- **Knockout:** A single-elimination bracket. Use exactly 2, 4, 8, or 16 teams. Choose manual pairings or a random draw; the random draw reveals teams with an animation. Knockout matches require a winner. When the bracket has semifinals, record the third-place playoff before the championship final. The championship final is the last result that completes the bracket. Once complete, the tournament summary shows the champion first, the finalist who lost the final as silver, and the third-place playoff winner as bronze.
- **League + knockout:** Choose single-leg or home-and-away knockout playoffs in Tournament settings before generating the playoffs. Complete the league first, then generate a playoff. The app qualifies 2 teams from leagues with fewer than 4 teams, 4 teams from leagues with 4–9 teams, and 8 teams from leagues with 10 or more teams.
- **Groups + knockout:** Choose single-leg or home-and-away knockout playoffs in Tournament settings before generating the playoffs. Choose 2, 4, or 8 groups, set the number of teams in each group, and choose how many teams advance from each group. The tournament can contain up to 16 teams, and the total qualifiers must be 4 or 8. Groups can be assigned manually or randomly. First-round knockout matches pair teams from different groups.

### 4. Generate fixtures and record results

Follow the prompts for the chosen format to generate fixtures. For knockout tournaments, choose manual pairings or a random draw. Use **Fixture view** to enter scores, or **Bracket view** to see the bracket and both leg scores with each tie’s aggregate. In two-leg playoff ties, the admin records both legs; if the aggregate is level, enter the decisive second-leg result after the tiebreak. The championship final and third-place playoff are always single-leg matches. Complete the league or group stage before generating its knockout playoff. In a hybrid tournament, deleting the knockout fixtures keeps league/group fixtures and results; deleting the league/group fixtures also deletes the dependent knockout fixtures.

### 5. Link viewer accounts to teams

Share the tournament invite link and ask participants to create an account or sign in, then join the tournament. In the **Users** section, select a participant and link them to an available team. You can also search for an account from the team list.

Each team can be linked to one user, and each user can be linked to one team per tournament. If you try to move a user who is already linked, the app asks you to confirm the switch. Existing links cannot be moved or removed after fixtures have been created. You can still link users to teams that do not yet have an assigned user.

### 6. Invite viewers

Share the tournament viewer link with participants and spectators. Viewers can follow tournament information; signed-in participants can join, use **My Fixtures** when linked to a team, and participate in tournament chat. Viewers cannot change scores or tournament settings.

When both finalists are known, the live room becomes available. A finalist can request screen-sharing approval, and the admin approves or denies the request. Only one finalist can stream at a time; viewers watch the approved stream.

## Viewer guide

1. Create an account or sign in, then open the invite link shared by the admin. You can also paste it from **Home → Join with invite link**.
2. If you opened the invite link directly, choose **Join tournament** to join and participate in chat.
3. After joining, find the tournament on your main account dashboard under **Viewer**. Open it there on future visits without using the invite link again.
4. Ask the admin to link your account to your team.
5. Once linked, use **My Fixtures** to follow your team’s matches. If your team qualifies, My Fixtures opens its knockout matches. Knockout rounds use bracket names; teams eliminated before the semifinals see an elimination notice, while semifinal losers see their third-place playoff. Enable browser notifications if you want match updates.
6. In the live room, request approval before sharing your screen. Screen sharing starts only after the admin approves it.

Viewers can report a suspected result or fixture error to the admin, but cannot edit tournament data.

## Install Kickoff Hub

On a supported browser, use the **Install app** prompt to add Kickoff Hub to your device. If the prompt is unavailable, open the browser menu and choose **Install app** or **Add to Home screen**. On iPhone or iPad, open Kickoff Hub in Safari, tap **Share**, then choose **Add to Home Screen**.

## Live-room requirements

- Screen sharing requires a supported browser and a secure connection (HTTPS). It is available on localhost during development.
- The browser will ask the finalist to choose what to share. The finalist can stop sharing, and the admin can stop the stream.
- The room is intended for a small audience and supports up to 10 spectators.

## Developer guide

Install Node.js and npm, then run these commands from the project directory:

```powershell
npm install
npm run dev
```

The development command starts the API server and Vite. Open `http://127.0.0.1:5173` in a browser.

Useful checks:

```powershell
npm test
npm run build
```

For production, build the app with `npm run build`, then start the Node server with `npm start`. The server uses the `PORT` environment variable when provided; otherwise it listens on port `3001`. Configure the production host to use HTTPS for remote viewer access, notifications, and screen sharing.

## Troubleshooting

- **A viewer cannot join:** Ask them to sign in or create an account, then use the tournament invite link and choose to join.
- **A user cannot be linked:** Each user can be linked to only one team in a tournament, and each team can have only one linked user.
- **A link cannot be moved:** Existing team links are locked after fixtures are created. Check the tournament’s fixture state before making assignments.
- **Screen sharing is unavailable:** Confirm both finalists are set, the admin has approved the request, the browser supports screen capture, and the site is using HTTPS (or localhost).
- **Notifications do not appear:** Check that notifications are supported and enabled for the site in the browser and operating system.
- **The development app does not open:** Confirm dependencies are installed and `npm run dev` is still running. Check the terminal for startup errors.

## Privacy and conduct

Treat invite links as shareable access to tournament information. Do not include private information in tournament chat or screen shares. Keep chat respectful and follow the tournament organizer’s rules.
