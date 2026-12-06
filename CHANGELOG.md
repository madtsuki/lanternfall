# lanternfall

## 0.1.0

### Minor Changes

- [`b0e1ad6`](https://github.com/osbytes/lanternfall/commit/b0e1ad6c5addcd1becd952c5525fb980fffa4555) Thanks [@dillonstreator](https://github.com/dillonstreator)! - First public release. Two firefly colonies, Dusk and Dawn, fight over a night garden in a single-screen arcade platformer that can be won four different ways. Play 2v2 to 5v5 with any mix of humans and bots, online in rooms, on one TV with phones as controllers, or both. One Docker image (`ghcr.io/osbytes/lanternfall`) serves the game and its relay on one port.

### Patch Changes

- [`da29194`](https://github.com/osbytes/lanternfall/commit/da2919456eef8cde97f0667195287aa57fbacb3b) Thanks [@dillonstreator](https://github.com/dillonstreator)! - An Ember carrying a seed can still thrust or fire. Carrying only slows it down.

- [`7d6554e`](https://github.com/osbytes/lanternfall/commit/7d6554e9e2d9d56f2b69789ee7bedbe9b9475bb3) Thanks [@dillonstreator](https://github.com/dillonstreator)! - A firefly upgrading in a kiln stays visible and can be taken out, and loses its seed if it is. Bots fly around ledges instead of getting stuck under them, keep their Matriarch out of reach of a rival ready to dive, take off from where they stand instead of walking back to a spot first, and Embers get off the beetle when they have somewhere better to be.

- [`7d6554e`](https://github.com/osbytes/lanternfall/commit/7d6554e9e2d9d56f2b69789ee7bedbe9b9475bb3) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Lanternfall has a logo: a garden lantern glowing Dusk violet and Dawn amber, with a glowseed falling from it. It shows on the menu, the loading screen and the phone controller, and as the browser tab icon, the home-screen icon and the link preview image.

- [`be327f5`](https://github.com/osbytes/lanternfall/commit/be327f5a3942dda7e1ae62e8f8d5ca9d66d8bbdb) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Ping the Matriarch from beside a kiln your team does not own and a bot Matriarch now flips the kiln, instead of flying over to you and leaving. She still comes to fight off anyone threatening you.

- [`5b846a8`](https://github.com/osbytes/lanternfall/commit/5b846a860b7ad38781556c9aa177c782dda08a11) Thanks [@dillonstreator](https://github.com/dillonstreator)! - A ping fades away over its 7 seconds instead of staying at full strength until it ends.

- [`5b846a8`](https://github.com/osbytes/lanternfall/commit/5b846a860b7ad38781556c9aa177c782dda08a11) Thanks [@dillonstreator](https://github.com/dillonstreator)! - The menu, loading screen, phone controller and debug overlay (F1) show the game version and commit, and every match log header records them (`app`, `commit`), as does the relay's `/health`. The relay now keeps match logs, reports and uploads for 30 days within 1 GB (`LOG_KEEP_DAYS`, `LOG_MAX_MB`), deleting the oldest first, and `npm start` runs the bundled relay again.
