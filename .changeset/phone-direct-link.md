---
"lanternfall": minor
---

Phones now send their buttons straight to the screen they play on over WebRTC, so on the same Wi-Fi a press no longer makes a round trip to the hosted relay. The relay still sets up the link and carries the buttons whenever the link is down or quiet. Links heal on their own after Wi-Fi blips and locked screens, a phone whose relay connection drops gets its slot back for 20 s instead of handing it to a bot, and a screen lets go of a silent phone's buttons after 1.5 s. The controller shows "· direct" while the link is up. Relay hosts can set `ICE_SERVERS` (a JSON array of STUN/TURN servers).
