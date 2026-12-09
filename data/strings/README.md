# Strings

Every word a player reads, by key. `en.json` is the source; a translation is a file beside it named
by its language tag (`de.json`, `pt-BR.json`, `zh-Hans.json`) with the same keys, plus its tag in
`locales.json`. The client loads only the language in use, and any key a translation lacks shows
the English.

## Shipped languages

`en` (source), `de`, `es`, `pt-BR`, `ru`, `zh-Hans`. The five translations are machine-made and have
not been reviewed by a native speaker; a review should start from the glossary below and each
file's names for the roles and win conditions (Russian and Chinese translate them, the others keep
the English names).

## Format

i18next JSON v4, flat keys:

- `{{name}}` is a placeholder. Keep every placeholder; move it wherever the sentence needs it.
- A key ending `_one` / `_other` is a plural form, chosen by `count`. Add the forms your language
  has (`_few`, `_many`, …) and leave out the ones it lacks.
- A few strings carry `<b>` or `<code>` markup. Keep the tags around the same words.
- Keys are ids. Never rename one to match new wording; change the text.

## Adding or changing text

1. Add the key to `en.json`. Use it with `t('the.key')` (`src/client/i18n.ts`), or
   `data-i18n="the.key"` in `index.html` / `pad.html` with the English written inline.
2. `npm run typecheck` rejects a key that is not in `en.json`. `npm test` (`tests/i18n.test.ts`)
   rejects a key nothing uses, markup whose key or inline English does not match, text in a page
   with no key, a sentence written into UI code, and a translation with unknown keys or changed
   placeholders.
3. Look at it in the test languages: `?lang=en-XA` (accented, longer) and `?lang=ar-XB`
   (right-to-left). Text that stays plain English there is not coming from this folder.

## Never translated

The match log, event names, ids, the debug overlay, the ASCII observation, room codes and key
letters. A match and its log are the same in every language; the language is a setting of the
device, like the volume. Text that must stay as written in a page carries `translate="no"`.

## Glossary

Use one word for each of these everywhere. Decide once per language whether a name is translated
or kept.

| Term                                      | What it is                                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------- |
| Dusk, Dawn                                | The two teams (violet moon, orange sun)                                         |
| Matriarch                                 | A team's one flying leader; losing all her wicks loses the match                |
| Glimmer                                   | The small walking firefly every other player starts as                          |
| Ember (Lance, Flare)                      | A Glimmer upgraded at a kiln into a flying fighter with a thrust or a bolt      |
| Gossamer                                  | A Glimmer upgraded for speed; still carries seeds                               |
| glowseed, seed                            | What Glimmers carry from pods to the hearth                                     |
| hearth                                    | A team's goal for seeds                                                         |
| kiln                                      | Where a Glimmer spends a seed to change form, once the Matriarch has claimed it |
| moonstone                                 | One of three stones a team lights by standing on it                             |
| wick                                      | One of the Matriarch's lives                                                    |
| beetle                                    | The neutral Lamp Beetle a Glimmer rides to its team's gate                      |
| Snuff, Harvest, Procession, Constellation | The four ways to win                                                            |
| Moonset, daybreak                         | The late phase of a match, and its time limit                                   |
| First Night                               | The guided first match                                                          |
| ping                                      | A Glimmer's call for its Matriarch                                              |
| screen, phone, room                       | A device showing the match, a phone used as a controller, the group they join   |

## Context for the less obvious keys

| Key                              | Context                                                                            |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| `play.watch` / `mode.watch.name` | Verb: watch a match played by bots                                                 |
| `who.role`, `who.anon`           | A team name and a role or form joined as a label: "Dusk Matriarch", "A Dawn Ember" |
| `hud.constellation`              | One short line under the clock; `{{seconds}}` counts down                          |
| `busy.*`                         | Fills `{{why}}` in `ping.busy`, inside brackets, lower case                        |
| `cause.*`                        | Fills `{{cause}}` in `feed.killed`, after "by"                                     |
| `end.sub.*`                      | One sentence under the result; `{{time}}` is a match clock time like 3:12          |
| `score.*`                        | Parts of the MVP line, each followed by its points                                 |
| `name.adjectives`, `name.nouns`  | Comma-separated lists for a friendly default nickname; any ten gentle words do     |
| `rules.keys.*`                   | Keyboard and gamepad key names as printed on the keys                              |
