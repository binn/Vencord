# PinFriendsList

Pins friends into your own categories at the top of the friends list.

- Right-click a friend → **Pin to Friends List** → pick a category, or **New Category…**. A friend is in one category at a time. **Unpin** is in the same submenu.
- Each category with at least one friend is its own section above the main list on the **Online** and **All** tabs, titled like "Work — 3".
- On the Online tab, pinned friends are shown even when they are offline. While you type in the search box, only matching online friends are shown, as usual.
- The main header's count leaves out the pinned friends that moved up.
- Rename and delete categories in the plugin's settings.

## How it works

Three replacements in the friends list component: one inserts the category sections before the main section and removes those friends from it, one corrects the main header's count, and one re-renders the list when pins change. Category headers are cloned from Discord's own section header.

For speed, the pins are mirrored from the settings into a plain lookup that is rebuilt only when they change, and the list's props are cached so an unchanged list is not re-rendered. An earlier version read the settings for every row on every update, which was slow with many friends.

Pins are saved in the plugin setting `categories`; see [PLUGIN_DATA.md](../../../PLUGIN_DATA.md). The older `pinnedIds` list is moved into a "Pinned" category the first time the plugin starts.
