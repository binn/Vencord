# UserKit

Tidies the menu you get when you right-click a user. These items move out of the main menu into one **User Kit** submenu, in this order:

1. TraceHide
2. Pin to Friends List
3. View Avatar (and View Server Avatar)
4. Pin DMs
5. Add / Change Friend Nickname
6. Add Note
7. Add to / Remove from Favorites

Items that aren't in a given menu (for example Pin DMs outside a DM) are simply absent from the submenu. With UserKit off, everything is back where it was.

## How it works

One global context-menu patch, which Vencord runs after every plugin's own patch, so the other plugins' items already exist. It takes the listed items out of the menu's groups and re-adds them under a **User Kit** item. Plugin items are found by id. Discord's own three (nickname, note, favorites) are found by id and, as a fallback, by their English label, because their ids could not be confirmed from the client's code. If one of those three stays in the main menu, its id or label differs from the ones in `KIT_ITEMS` in `index.tsx`.

No settings, no stored data.
