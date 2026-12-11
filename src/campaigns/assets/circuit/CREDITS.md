# Circuit tile artwork: credits

The nine tile images in this folder come from **Circuit Craftsman**:

- **Source:** the OhMyGame examples repository, https://github.com/WhiteTowerAI/ohmygame-examples
- **Path:** `web-game/circuit-craftsman/public/art/circuit-craftsman/tiles/`
- **Commit:** `02eaf66bab0b083c9bda33274ec759bfe3bda886`
- **License:** Apache License 2.0

The images were made for the original game and are copied unchanged. The logic and levels in `src/campaigns/circuit-levels.ts` are adapted from the same game's `src/game/rules.ts` and `src/game/levels.ts`.

What changed for the campaign mini game:
- only the 30 levels on 4×4, 5×5 and 6×6 boards are kept;
- there is no Phaser, solver, save data, skins or level menu;
- the board is rendered with the DOM in `widget-games.client.js`.
