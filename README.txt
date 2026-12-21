MOONKS VS GOLAS - HTML5 / WebXR build with free peer-to-peer public lobbies

PUT IT ON ITCH.IO
1. New project -> Kind of project: HTML.
2. Upload moonks-vs-golas-itch.zip, tick "This file will be played in the browser".
3. Viewport 1280x720, enable fullscreen button. Publish.

HOW MULTIPLAYER WORKS (no server of yours)
- On load the game tries public lobby IDs mvg-v1-public-1, -2, ... through the free PeerJS cloud.
- First player to claim an ID becomes HOST of that lobby; everyone after connects to the host.
- A lobby holds 14 players; extra players automatically go to the next lobby.
- Empty slots are filled by bots. When a real player joins, they replace a bot (during a round they join as a ghost until the next round).
- If the host closes the game, the lobby ends and everyone is sent to find a new one.

CONTROLS
Desktop: WASD, Shift, Space, mouse, LMB shoot / click the lobby computer, RMB aim, R reload, Q drop cash,
         1-6 weapon, F sight, V suppressor, B laser (lobby), Enter skip intermission, M mute.
VR (press ENTER VR): hold grip while a hand touches floor/wall/furniture and push to move. Trigger fire, A/B reload,
         left X/Y drop cash, right stick snap-turn, left stick optional walking.
